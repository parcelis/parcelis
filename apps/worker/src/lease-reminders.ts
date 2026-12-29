import {
  NotificationDeliveryChannel,
  OutboxEventStatus,
  recordNotificationDeliveryQueued,
  recordOutboxEvent,
  type PrismaClient,
} from "@parcelis/db";
import {
  addCalendarDays,
  LEASE_EXPIRATION_REMINDER_STATUSES,
  getEarlyLeaseReminderRetryAt,
  getLeaseReminderEmailIdempotencyKey,
  isLeaseReminderEligibleNow,
  LEASE_REMINDER_GRACE_DAYS,
  outboxEventTypes,
  subtractCalendarDays,
  syncLeaseReminders,
  type LeaseReminderOutboxPayload,
  type NotificationEmailOutboxJob,
} from "@parcelis/jobs";
import { getBillingCalendarDate } from "@parcelis/schemas/invoice-balances";

const batchSize = 100;
const maxReminderLeadDays = 365;
const reconciliationLeadWindowDays = 2;
const maxNotificationEmailSubjectLength = 300;

export function formatLeaseReminderSubject(
  kind: "start" | "expiration",
  propertyName: string,
  unitLabel: string,
  targetDate: string,
) {
  const fullSubject =
    kind === "start"
      ? `Upcoming lease start: ${propertyName} · ${unitLabel === "Unit" ? unitLabel : `Unit ${unitLabel}`} (${targetDate})`
      : `Upcoming lease expiration: ${propertyName} · ${unitLabel === "Unit" ? unitLabel : `Unit ${unitLabel}`} (${targetDate})`;
  if (fullSubject.length <= maxNotificationEmailSubjectLength) {
    return fullSubject;
  }
  return `${fullSubject.slice(0, maxNotificationEmailSubjectLength - 1)}…`;
}

function addUtcDays(date: Date, days: number) {
  return new Date(date.getTime() + days * 86_400_000);
}

function isWithinReconciliationWindow(
  lease: {
    status: string;
    termType: string | null;
    startsOn: Date | null;
    endsOn: Date | null;
    continueMonthToMonthAfterEnd: boolean;
    renewal: { id: number } | null;
    organization?: {
      timeZone: string;
      leaseStartReminderDays: number | null;
      leaseExpirationReminderDays: number | null;
    } | null;
  },
  now: Date,
) {
  const organization = lease.organization;
  if (!organization) return true;

  const today = getBillingCalendarDate(organization.timeZone, now);
  const windowStart = subtractCalendarDays(today, LEASE_REMINDER_GRACE_DAYS + 1);
  const windowEnd = addCalendarDays(today, reconciliationLeadWindowDays);

  if (lease.status === "scheduled" && lease.startsOn && organization.leaseStartReminderDays !== null) {
    const remindOn = subtractCalendarDays(
      lease.startsOn.toISOString().slice(0, 10),
      organization.leaseStartReminderDays,
    );
    if (remindOn >= windowStart && remindOn <= windowEnd) {
      return true;
    }
  }

  if (
    LEASE_EXPIRATION_REMINDER_STATUSES.includes(lease.status) &&
    lease.termType === "fixed" &&
    !lease.continueMonthToMonthAfterEnd &&
    !lease.renewal &&
    lease.endsOn &&
    organization.leaseExpirationReminderDays !== null
  ) {
    const remindOn = subtractCalendarDays(
      lease.endsOn.toISOString().slice(0, 10),
      organization.leaseExpirationReminderDays,
    );
    if (remindOn >= windowStart && remindOn <= windowEnd) {
      return true;
    }
  }

  return false;
}

export function getLeaseUrl(slug: string, leaseId: number) {
  const environment = process.env.ENVIRONMENT?.trim() || process.env.NODE_ENV?.trim();
  const rawBaseUrl = process.env.NEXTAUTH_URL?.trim() || process.env.WEB_ORIGIN?.trim();
  const baseUrl = rawBaseUrl || (environment === "production" ? "" : "http://localhost:30000");

  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new Error("NEXTAUTH_URL or WEB_ORIGIN must be a valid public HTTP or HTTPS URL.");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("NEXTAUTH_URL or WEB_ORIGIN must use the http or https protocol.");
  }

  return new URL(`/o/${slug}/leases/${leaseId}`, parsed).toString();
}

export async function resolveQueuedLeaseReminderRecipient(
  prisma: PrismaClient,
  payload: Pick<NotificationEmailOutboxJob, "organizationId" | "recipientId" | "email" | "template">,
  now = new Date(),
) {
  if (payload.template?.kind !== "lease-admin-reminder") {
    return payload.email;
  }

  const template = payload.template;
  if (!template.remindOn) return null;
  const [organization, lease, membership] = await Promise.all([
    prisma.organization.findUnique({
      where: { id: payload.organizationId },
      select: {
        id: true,
        timeZone: true,
        leaseStartReminderDays: true,
        leaseExpirationReminderDays: true,
      },
    }),
    prisma.lease.findFirst({
      where: { id: template.leaseId, organizationId: payload.organizationId },
      select: {
        id: true,
        organizationId: true,
        status: true,
        termType: true,
        startsOn: true,
        endsOn: true,
        continueMonthToMonthAfterEnd: true,
        archivedAt: true,
        renewal: { select: { id: true } },
      },
    }),
    prisma.organizationMembership.findFirst({
      where: {
        organizationId: payload.organizationId,
        userId: payload.recipientId,
        role: { in: ["owner", "administrator"] },
        user: { accountStatus: "active" },
      },
      select: { user: { select: { email: true } } },
    }),
  ]);

  if (!organization || !lease || !membership) {
    return null;
  }

  const eligible = isLeaseReminderEligibleNow(
    lease,
    organization,
    {
      organizationId: payload.organizationId,
      leaseId: template.leaseId,
      kind: template.reminderKind,
      targetDate: template.relevantDate,
      remindOn: template.remindOn,
    },
    now,
  );
  return eligible ? membership.user.email : null;
}

export async function verifyQueuedLeaseReminderEligibility(
  prisma: PrismaClient,
  payload: Pick<NotificationEmailOutboxJob, "organizationId" | "recipientId" | "email" | "template">,
  now = new Date(),
) {
  return Boolean(await resolveQueuedLeaseReminderRecipient(prisma, payload, now));
}

export async function processLeaseReminder(
  prisma: PrismaClient,
  payload: LeaseReminderOutboxPayload,
  now = new Date(),
) {
  const [organization, lease] = await Promise.all([
    prisma.organization.findUnique({
      where: { id: payload.organizationId },
      select: {
        id: true,
        slug: true,
        timeZone: true,
        leaseStartReminderDays: true,
        leaseExpirationReminderDays: true,
      },
    }),
    prisma.lease.findFirst({
      where: { id: payload.leaseId, organizationId: payload.organizationId },
      select: {
        id: true,
        organizationId: true,
        status: true,
        termType: true,
        startsOn: true,
        endsOn: true,
        continueMonthToMonthAfterEnd: true,
        archivedAt: true,
        property: { select: { name: true } },
        unit: { select: { name: true } },
        renewal: { select: { id: true } },
      },
    }),
  ]);

  if (!isLeaseReminderEligibleNow(lease, organization, payload, now) || !lease || !organization) {
    const retryAt = getEarlyLeaseReminderRetryAt(lease, organization, payload, now);
    return retryAt ? { sent: 0, skipped: true, retryAt } : { sent: 0, skipped: true };
  }

  const memberships = await prisma.organizationMembership.findMany({
    where: {
      organizationId: organization.id,
      role: { in: ["owner", "administrator"] },
      user: { accountStatus: "active" },
    },
    select: {
      user: { select: { id: true, email: true, name: true } },
    },
  });

  if (memberships.length === 0) {
    return { sent: 0, skipped: false };
  }

  const propertyName = lease.property?.name ?? "Property";
  const unitLabel = lease.unit?.name ?? "Unit";
  const leaseUrl = getLeaseUrl(organization.slug, lease.id);
  const subject = formatLeaseReminderSubject(payload.kind, propertyName, unitLabel, payload.targetDate);
  const body =
    payload.kind === "start"
      ? `Lease #${lease.id} for ${propertyName} (${unitLabel === "Unit" ? unitLabel : `Unit ${unitLabel}`}) is scheduled to start on ${payload.targetDate}. Review it at ${leaseUrl}.`
      : `Lease #${lease.id} for ${propertyName} (${unitLabel === "Unit" ? unitLabel : `Unit ${unitLabel}`}) is scheduled to expire on ${payload.targetDate}. Review it at ${leaseUrl}.`;

  await prisma.$transaction(async (tx) => {
    for (const membership of memberships) {
      const idempotencyKey = getLeaseReminderEmailIdempotencyKey(
        lease.id,
        payload.kind,
        payload.targetDate,
        payload.remindOn,
        membership.user.id,
      );
      const outboxEvent = await recordOutboxEvent(tx, {
        organizationId: organization.id,
        eventType: outboxEventTypes.notificationEmail,
        schemaVersion: 1,
        idempotencyKey,
        payload: {
          organizationId: organization.id,
          recipientId: membership.user.id,
          recipientType: "organization_admin",
          email: membership.user.email,
          subject,
          body,
          template: {
            kind: "lease-admin-reminder",
            reminderKind: payload.kind,
            propertyName,
            unitLabel,
            leaseId: lease.id,
            relevantDate: payload.targetDate,
            leaseUrl,
          },
        },
      });
      await recordNotificationDeliveryQueued(tx, {
        organizationId: organization.id,
        outboxEventId: outboxEvent.id,
        channel: NotificationDeliveryChannel.email,
        recipientId: membership.user.id,
        recipientType: "organization_admin",
        destination: membership.user.email,
        subject,
        idempotencyKey,
      });
    }
  });

  return { sent: memberships.length, skipped: false };
}

export async function reconcileLeaseReminders(prisma: PrismaClient, now = new Date()) {
  const minDate = addUtcDays(now, -reconciliationLeadWindowDays);
  const maxDate = addUtcDays(now, maxReminderLeadDays + reconciliationLeadWindowDays);
  let lastId = 0;
  while (true) {
    const leases = await prisma.lease.findMany({
      where: {
        id: { gt: lastId },
        archivedAt: null,
        OR: [
          {
            status: "scheduled",
            startsOn: { gte: minDate, lte: maxDate },
            organization: { leaseStartReminderDays: { not: null } },
          },
          {
            status: { in: ["scheduled", "active", "notice"] },
            termType: "fixed",
            continueMonthToMonthAfterEnd: false,
            renewal: { is: null },
            endsOn: { gte: minDate, lte: maxDate },
            organization: { leaseExpirationReminderDays: { not: null } },
          },
        ],
      },
      select: {
        id: true,
        organizationId: true,
        status: true,
        termType: true,
        startsOn: true,
        endsOn: true,
        continueMonthToMonthAfterEnd: true,
        renewal: { select: { id: true } },
        organization: {
          select: {
            timeZone: true,
            leaseStartReminderDays: true,
            leaseExpirationReminderDays: true,
          },
        },
      },
      orderBy: { id: "asc" },
      take: batchSize,
    });
    for (const lease of leases) {
      lastId = lease.id;
      if (!isWithinReconciliationWindow(lease, now)) continue;
      await syncLeaseReminders(prisma, { organizationId: lease.organizationId, leaseId: lease.id, now }).catch(
        (error) => console.error(`[parcelis] Could not reconcile reminders for lease ${lease.id}:`, error),
      );
    }
    if (leases.length < batchSize) break;
  }

  // Suppress any remaining pending reminders for leases that were archived or deleted/ended out-of-band.
  if (typeof prisma.outboxEvent?.findMany !== "function") return;
  const pendingReminders = await prisma.outboxEvent.findMany({
    where: {
      eventType: outboxEventTypes.leaseReminder,
      status: OutboxEventStatus.pending,
      availableAt: { lte: now },
    },
    select: { id: true, organizationId: true, payload: true },
    take: batchSize,
  });
  for (const event of pendingReminders) {
    const data = event.payload as Partial<LeaseReminderOutboxPayload> | null;
    if (data && typeof data.leaseId === "number") {
      await syncLeaseReminders(prisma, {
        organizationId: event.organizationId,
        leaseId: data.leaseId,
        now,
      }).catch(() => undefined);
    }
  }
}
