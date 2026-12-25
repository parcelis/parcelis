import { outboxEventTypes, type LeaseReminderOutboxPayload } from "./contracts.js";
import { getCalendarDate, getStartOfCalendarDate } from "./lease-dates.js";

export const LEASE_REMINDER_GRACE_DAYS = 1;
export const LEASE_REMINDER_SUPPRESSED_ERROR = "Lease reminder is no longer eligible.";
export const LEASE_EXPIRATION_REMINDER_STATUSES: string[] = ["scheduled", "active", "notice"];

export type LeaseReminderKind = "start" | "expiration";

export type LeaseReminderLeaseSnapshot = {
  id: number;
  organizationId: number;
  status: string;
  termType: string | null;
  startsOn: Date | null;
  endsOn: Date | null;
  continueMonthToMonthAfterEnd: boolean;
  archivedAt: Date | null;
  renewal?: { id: number } | null;
};

export type LeaseReminderOrganizationSnapshot = {
  id: number;
  timeZone: string;
  leaseStartReminderDays: number | null;
  leaseExpirationReminderDays: number | null;
};

export type PlannedLeaseReminder = {
  kind: LeaseReminderKind;
  targetDate: string;
  remindOn: string;
  availableAt: Date;
  idempotencyKey: string;
  payload: LeaseReminderOutboxPayload;
};

export function addCalendarDays(date: string, days: number): string {
  const [yearPart, monthPart, dayPart] = date.split("-");
  const year = Number(yearPart);
  const month = Number(monthPart);
  const day = Number(dayPart);
  const utc = new Date(Date.UTC(year, month - 1, day + days));
  if (!Number.isFinite(utc.getTime())) {
    throw new Error(`Invalid calendar date: ${date}`);
  }
  return utc.toISOString().slice(0, 10);
}

export function subtractCalendarDays(date: string, days: number): string {
  return addCalendarDays(date, -days);
}

export function getLeaseReminderIdempotencyKey(
  leaseId: number,
  kind: LeaseReminderKind,
  targetDate: string,
  remindOn: string,
) {
  return `lease:${leaseId}:reminder:${kind}:${targetDate}:${remindOn}`;
}

export function getLeaseReminderEmailIdempotencyKey(
  leaseId: number,
  kind: LeaseReminderKind,
  targetDate: string,
  remindOn: string,
  recipientId: number,
) {
  return `lease-reminder:${leaseId}:${kind}:${targetDate}:${remindOn}:user:${recipientId}`;
}

function toCalendarDateString(value: Date | null) {
  return value ? value.toISOString().slice(0, 10) : null;
}

export function planLeaseReminders(
  lease: LeaseReminderLeaseSnapshot,
  organization: LeaseReminderOrganizationSnapshot,
  now = new Date(),
): PlannedLeaseReminder[] {
  if (lease.archivedAt) return [];

  const today = getCalendarDate(now, organization.timeZone);
  const planned: PlannedLeaseReminder[] = [];

  if (organization.leaseStartReminderDays !== null && lease.status === "scheduled" && lease.startsOn) {
    const targetDate = toCalendarDateString(lease.startsOn)!;
    const remindOn = subtractCalendarDays(targetDate, organization.leaseStartReminderDays);
    const graceCutoff = addCalendarDays(remindOn, LEASE_REMINDER_GRACE_DAYS);
    if (today < targetDate && today <= graceCutoff) {
      const scheduledAt = getStartOfCalendarDate(remindOn, organization.timeZone);
      planned.push({
        kind: "start",
        targetDate,
        remindOn,
        availableAt: scheduledAt > now ? scheduledAt : now,
        idempotencyKey: getLeaseReminderIdempotencyKey(lease.id, "start", targetDate, remindOn),
        payload: {
          organizationId: organization.id,
          leaseId: lease.id,
          kind: "start",
          targetDate,
          remindOn,
        },
      });
    }
  }

  if (
    organization.leaseExpirationReminderDays !== null &&
    LEASE_EXPIRATION_REMINDER_STATUSES.includes(lease.status) &&
    lease.termType === "fixed" &&
    !lease.continueMonthToMonthAfterEnd &&
    !lease.renewal &&
    lease.endsOn
  ) {
    const targetDate = toCalendarDateString(lease.endsOn)!;
    const remindOn = subtractCalendarDays(targetDate, organization.leaseExpirationReminderDays);
    const graceCutoff = addCalendarDays(remindOn, LEASE_REMINDER_GRACE_DAYS);
    if (today < targetDate && today <= graceCutoff) {
      const scheduledAt = getStartOfCalendarDate(remindOn, organization.timeZone);
      planned.push({
        kind: "expiration",
        targetDate,
        remindOn,
        availableAt: scheduledAt > now ? scheduledAt : now,
        idempotencyKey: getLeaseReminderIdempotencyKey(lease.id, "expiration", targetDate, remindOn),
        payload: {
          organizationId: organization.id,
          leaseId: lease.id,
          kind: "expiration",
          targetDate,
          remindOn,
        },
      });
    }
  }

  return planned;
}

export function isLeaseReminderEligibleForConfig(
  lease: LeaseReminderLeaseSnapshot | null,
  organization: LeaseReminderOrganizationSnapshot | null,
  payload: LeaseReminderOutboxPayload,
) {
  if (!lease || !organization || lease.archivedAt || lease.organizationId !== organization.id) {
    return false;
  }

  if (payload.kind === "start") {
    return (
      organization.leaseStartReminderDays !== null &&
      lease.status === "scheduled" &&
      toCalendarDateString(lease.startsOn) === payload.targetDate &&
      subtractCalendarDays(payload.targetDate, organization.leaseStartReminderDays) === payload.remindOn
    );
  }

  return (
    organization.leaseExpirationReminderDays !== null &&
    LEASE_EXPIRATION_REMINDER_STATUSES.includes(lease.status) &&
    lease.termType === "fixed" &&
    !lease.continueMonthToMonthAfterEnd &&
    !lease.renewal &&
    toCalendarDateString(lease.endsOn) === payload.targetDate &&
    subtractCalendarDays(payload.targetDate, organization.leaseExpirationReminderDays) === payload.remindOn
  );
}

export function getEarlyLeaseReminderRetryAt(
  lease: LeaseReminderLeaseSnapshot | null,
  organization: LeaseReminderOrganizationSnapshot | null,
  payload: LeaseReminderOutboxPayload,
  now = new Date(),
) {
  if (!isLeaseReminderEligibleForConfig(lease, organization, payload) || !organization) {
    return null;
  }
  const today = getCalendarDate(now, organization.timeZone);
  if (today >= payload.remindOn || payload.remindOn >= payload.targetDate) {
    return null;
  }
  return getStartOfCalendarDate(payload.remindOn, organization.timeZone);
}

export function isLeaseReminderEligibleNow(
  lease: LeaseReminderLeaseSnapshot | null,
  organization: LeaseReminderOrganizationSnapshot | null,
  payload: LeaseReminderOutboxPayload,
  now = new Date(),
) {
  if (!isLeaseReminderEligibleForConfig(lease, organization, payload) || !organization) {
    return false;
  }

  const today = getCalendarDate(now, organization.timeZone);
  const graceCutoff = addCalendarDays(payload.remindOn, LEASE_REMINDER_GRACE_DAYS);
  return today >= payload.remindOn && today < payload.targetDate && today <= graceCutoff;
}

export type LeaseReminderSyncClient = {
  organization: {
    findUnique: (args: {
      where: { id: number };
      select: { id: true; timeZone: true; leaseStartReminderDays: true; leaseExpirationReminderDays: true };
    }) => Promise<LeaseReminderOrganizationSnapshot | null>;
  };
  lease: {
    findFirst: (args: {
      where: { id: number; organizationId: number };
      select: {
        id: true;
        organizationId: true;
        status: true;
        termType: true;
        startsOn: true;
        endsOn: true;
        continueMonthToMonthAfterEnd: true;
        archivedAt: true;
        renewal: { select: { id: true } };
      };
    }) => Promise<LeaseReminderLeaseSnapshot | null>;
    findMany: (args: {
      where: {
        organizationId: number;
        archivedAt: null;
        status: { in: Array<"scheduled" | "active" | "notice"> };
      };
      select: {
        id: true;
        organizationId: true;
        status: true;
        termType: true;
        startsOn: true;
        endsOn: true;
        continueMonthToMonthAfterEnd: true;
        archivedAt: true;
        renewal: { select: { id: true } };
      };
    }) => Promise<LeaseReminderLeaseSnapshot[]>;
  };
  outboxEvent: {
    deleteMany: (args: {
      where: {
        organizationId: number;
        eventType: string;
        status: "pending";
        idempotencyKey: { startsWith: string; notIn?: string[] };
      };
    }) => Promise<unknown>;
    createMany: (args: {
      data: Array<{
        organizationId: number;
        eventType: string;
        schemaVersion: number;
        payload: LeaseReminderOutboxPayload;
        idempotencyKey: string;
        availableAt: Date;
      }>;
      skipDuplicates: true;
    }) => Promise<unknown>;
    updateMany?: (args: {
      where: {
        organizationId: number;
        eventType: string;
        status: "pending";
        idempotencyKey: string;
        lastError: null;
      };
      data: {
        availableAt: Date;
      };
    }) => Promise<unknown>;
  };
};

async function upsertPlannedReminders(
  client: Pick<LeaseReminderSyncClient, "outboxEvent">,
  organizationId: number,
  planned: PlannedLeaseReminder[],
) {
  if (planned.length === 0) return;

  await client.outboxEvent.createMany({
    data: planned.map((item) => ({
      organizationId,
      eventType: outboxEventTypes.leaseReminder,
      schemaVersion: 1,
      payload: item.payload,
      idempotencyKey: item.idempotencyKey,
      availableAt: item.availableAt,
    })),
    skipDuplicates: true,
  });

  if (typeof client.outboxEvent.updateMany === "function") {
    for (const item of planned) {
      await client.outboxEvent.updateMany({
        where: {
          organizationId,
          eventType: outboxEventTypes.leaseReminder,
          status: "pending",
          idempotencyKey: item.idempotencyKey,
          lastError: null,
        },
        data: {
          availableAt: item.availableAt,
        },
      });
    }
  }
}

async function applyPlannedReminders(
  client: Pick<LeaseReminderSyncClient, "outboxEvent">,
  organizationId: number,
  leaseId: number,
  planned: PlannedLeaseReminder[],
) {
  const prefix = `lease:${leaseId}:reminder:`;
  const desiredKeys = planned.map((item) => item.idempotencyKey);

  await client.outboxEvent.deleteMany({
    where: {
      organizationId,
      eventType: outboxEventTypes.leaseReminder,
      status: "pending",
      idempotencyKey: desiredKeys.length > 0 ? { startsWith: prefix, notIn: desiredKeys } : { startsWith: prefix },
    },
  });

  await upsertPlannedReminders(client, organizationId, planned);
}

export async function syncLeaseReminders(
  client: Pick<LeaseReminderSyncClient, "organization" | "lease" | "outboxEvent">,
  { organizationId, leaseId, now = new Date() }: { organizationId: number; leaseId: number; now?: Date },
) {
  if (typeof client.outboxEvent?.deleteMany !== "function" || typeof client.outboxEvent?.createMany !== "function") {
    return [];
  }
  const [organization, lease] = await Promise.all([
    client.organization.findUnique({
      where: { id: organizationId },
      select: { id: true, timeZone: true, leaseStartReminderDays: true, leaseExpirationReminderDays: true },
    }),
    client.lease.findFirst({
      where: { id: leaseId, organizationId },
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
  ]);

  if (!organization || !lease) {
    await applyPlannedReminders(client, organizationId, leaseId, []);
    return [];
  }

  const planned = planLeaseReminders(lease, organization, now);
  await applyPlannedReminders(client, organizationId, leaseId, planned);
  return planned;
}

export async function syncOrganizationLeaseReminders(
  client: LeaseReminderSyncClient,
  organizationId: number,
  now = new Date(),
) {
  if (
    typeof client.outboxEvent?.deleteMany !== "function" ||
    typeof client.outboxEvent?.createMany !== "function" ||
    typeof client.lease?.findMany !== "function"
  ) {
    return;
  }
  const [organization, leases] = await Promise.all([
    client.organization.findUnique({
      where: { id: organizationId },
      select: { id: true, timeZone: true, leaseStartReminderDays: true, leaseExpirationReminderDays: true },
    }),
    client.lease.findMany({
      where: {
        organizationId,
        archivedAt: null,
        status: { in: ["scheduled", "active", "notice"] },
      },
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
  ]);

  if (!organization) return;

  const allPlanned = leases.flatMap((lease) => planLeaseReminders(lease, organization, now));
  const desiredKeys = allPlanned.map((item) => item.idempotencyKey);

  await client.outboxEvent.deleteMany({
    where: {
      organizationId,
      eventType: outboxEventTypes.leaseReminder,
      status: "pending",
      idempotencyKey: desiredKeys.length > 0 ? { startsWith: "lease:", notIn: desiredKeys } : { startsWith: "lease:" },
    },
  });

  await upsertPlannedReminders(client, organizationId, allPlanned);
}
