import { ActivitySubjectType, createLeaseRentInvoices, LeaseStatus, Prisma, type PrismaClient } from "@parcelis/db";
import { getCalendarDate } from "@parcelis/jobs";
import { formatInvoiceNumber, leaseAmendmentInputSchema, planLeaseRentExtension } from "@parcelis/schemas";
import { inferRentGeneratedThrough } from "./rent-schedule-progress.js";
import { leaseRentReconciliationJobName } from "@parcelis/jobs";
import type { Queue } from "bullmq";

const statuses: LeaseStatus[] = [LeaseStatus.active, LeaseStatus.notice, LeaseStatus.scheduled];
const dateOnly = (date: Date) => date.toISOString().slice(0, 10);
const monthIndex = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
const monthStart = (index: number) => new Date(Date.UTC(Math.floor(index / 12), index % 12, 1));
const monthEnd = (index: number) => new Date(Date.UTC(Math.floor(index / 12), (index % 12) + 1, 0));

async function recordRentRecovery(
  tx: Prisma.TransactionClient,
  lease: { id: number; organizationId: number; propertyId: number | null; rentGenerationFailure: string | null },
) {
  if (!lease.rentGenerationFailure) return;
  await tx.activityEvent.create({
    data: {
      organizationId: lease.organizationId,
      subjectType: ActivitySubjectType.lease,
      subjectId: lease.id,
      subjectLabel: `Lease #${lease.id}`,
      propertyId: lease.propertyId,
      action: "lease.rent_generation_recovered",
    },
  });
}

async function inferProgress(
  tx: Prisma.TransactionClient,
  lease: Prisma.LeaseGetPayload<{ include: { organization: true; tenants: true; rentCharge: true } }>,
) {
  const invoices = await tx.invoice.findMany({
    where: {
      organizationId: lease.organizationId,
      leaseId: lease.id,
      isSecurityDeposit: false,
      sourceKey: { startsWith: "rent:" },
    },
    select: { sourceKey: true, periodStartsOn: true, periodEndsOn: true },
  });
  const amendmentEvents = await tx.activityEvent.findMany({
    where: {
      organizationId: lease.organizationId,
      subjectType: ActivitySubjectType.lease,
      subjectId: lease.id,
      action: "lease.amended",
    },
    select: { metadata: true },
  });
  const billingIdentity = leaseAmendmentInputSchema.pick({ billingResponsibility: true, tenantIds: true });
  const amendments = amendmentEvents.map(({ metadata }) => {
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
      throw new Error("Rent schedule history needs review before automatic generation.");
    }
    const before = billingIdentity.safeParse(metadata.before);
    const after = billingIdentity.safeParse(metadata.after);
    if (typeof metadata.effectiveOn !== "string" || !before.success || !after.success) {
      throw new Error("Rent schedule history needs review before automatic generation.");
    }
    return { effectiveOn: metadata.effectiveOn, before: before.data, after: after.data };
  });
  return inferRentGeneratedThrough({
    startsOn: lease.startsOn!,
    invoices,
    billingResponsibility: lease.billingResponsibility!,
    tenantIds: lease.tenants.filter((tenant) => !tenant.removedOn).map((tenant) => tenant.tenantId),
    amendments,
    allowedFinalEnd: lease.termType === "fixed" && lease.continueMonthToMonthAfterEnd ? lease.endsOn : null,
  });
}

export async function extendLeaseRentSchedule(
  prisma: PrismaClient,
  organizationId: number,
  leaseId: number,
  now = new Date(),
) {
  return prisma.$transaction(
    async (tx) => {
      const lease = await tx.lease.findFirst({
        where: { id: leaseId, organizationId },
        include: { organization: true, tenants: true, rentCharge: true },
      });
      if (!lease || !statuses.includes(lease.status)) return false;
      if (lease.termType !== "month_to_month" && !(lease.termType === "fixed" && lease.continueMonthToMonthAfterEnd)) {
        return false;
      }
      if (lease.termType === "month_to_month" && lease.endsOn) return false;
      const ended = await tx.activityEvent.findFirst({
        where: {
          organizationId,
          subjectType: ActivitySubjectType.lease,
          subjectId: leaseId,
          action: "lease.termination_recorded",
        },
        select: { id: true },
      });
      if (ended) return false;
      if (!lease.startsOn || !lease.propertyId || !lease.monthlyRentCents || !lease.billingResponsibility) {
        throw new Error("Lease billing details are incomplete. Review the lease before retrying.");
      }
      const rentCharge =
        lease.rentCharge ?? (await tx.invoiceCharge.findFirst({ where: { organizationId, isDefault: true } }));
      if (!rentCharge) throw new Error("Configure a rent charge before retrying.");
      const rentScheduleMonths = lease.organization.rentScheduleMonths;
      if (!Number.isInteger(rentScheduleMonths) || rentScheduleMonths < 1 || rentScheduleMonths > 24)
        throw new Error("The rent schedule length is invalid.");
      const today = getCalendarDate(now, lease.organization.timeZone);
      const targetMonth = monthIndex(today) + rentScheduleMonths - 1;
      let through = lease.rentGeneratedThrough;
      if (!through) through = await inferProgress(tx, lease);
      let progressAdvanced = false;
      let partialContinuation = false;
      let startsOn!: Date;
      let endsOn!: Date;
      for (let pass = 0; pass < 2; pass += 1) {
        const throughMonth = monthIndex(dateOnly(through));
        partialContinuation =
          dateOnly(through) !== dateOnly(monthEnd(throughMonth)) &&
          lease.termType === "fixed" &&
          lease.continueMonthToMonthAfterEnd &&
          lease.endsOn !== null &&
          dateOnly(through) === dateOnly(lease.endsOn);
        if (dateOnly(through) !== dateOnly(monthEnd(throughMonth)) && !partialContinuation) {
          throw new Error("The last billed period is partial and needs review.");
        }
        const nextMonth = throughMonth + (partialContinuation ? 0 : 1);
        const nextStart = partialContinuation
          ? new Date(Date.UTC(through.getUTCFullYear(), through.getUTCMonth(), through.getUTCDate() + 1))
          : monthStart(nextMonth);
        if (nextMonth > targetMonth) {
          if (!lease.rentGeneratedThrough || lease.rentGenerationFailure || progressAdvanced) {
            const updated = await tx.lease.updateMany({
              where: {
                id: leaseId,
                organizationId,
                revision: lease.revision,
                rentGeneratedThrough: lease.rentGeneratedThrough,
              },
              data: { rentGeneratedThrough: through, rentGenerationFailure: null },
            });
            if (updated.count !== 1) throw new Error("Lease changed while generating rent. Retry the operation.");
            await recordRentRecovery(tx, lease);
          }
          return false;
        }
        if (lease.amendmentEffectiveOn && dateOnly(nextStart) < dateOnly(lease.amendmentEffectiveOn)) {
          throw new Error("Earlier billing terms need review before rent can be generated.");
        }
        const finalMonth = Math.min(targetMonth, nextMonth + 11);
        startsOn = nextStart;
        endsOn = monthEnd(finalMonth);
        const overlap = await tx.invoice.findFirst({
          where: {
            organizationId,
            leaseId,
            isSecurityDeposit: false,
            periodStartsOn: { lte: endsOn },
            periodEndsOn: { gte: startsOn },
          },
          select: { id: true },
        });
        if (!overlap) break;
        if (pass === 0) {
          try {
            const inferred = await inferProgress(tx, lease);
            if (dateOnly(inferred) > dateOnly(through)) {
              through = inferred;
              progressAdvanced = true;
              continue;
            }
          } catch {
            // Keep the saved cursor; the normal overlap check reports invoices that need review.
          }
        }
        throw new Error("Existing invoices overlap the next rent period. Reconcile them before retrying.");
      }
      const roster = lease.tenants.filter(
        ({ assignedOn, removedOn }) => (!assignedOn || assignedOn <= startsOn) && (!removedOn || removedOn > startsOn),
      );
      if (
        lease.tenants.some(
          ({ assignedOn, removedOn }) =>
            (assignedOn && assignedOn > startsOn && assignedOn <= endsOn) ||
            (removedOn && removedOn > startsOn && removedOn <= endsOn),
        )
      )
        throw new Error("Resident changes during the generation period need review.");
      const charges = planLeaseRentExtension({
        startsOn: dateOnly(startsOn),
        endsOn: dateOnly(endsOn),
        monthlyRentCents: lease.monthlyRentCents,
        rentDueDay: lease.rentDueDay,
        billingResponsibility: lease.billingResponsibility,
        tenantIds: roster.map(({ tenantId }) => tenantId),
        tenantAllocations:
          lease.billingResponsibility === "individual"
            ? roster.map(({ tenantId, rentShareCents }) => ({ tenantId, rentShareCents: rentShareCents ?? 0 }))
            : [],
      });
      if (partialContinuation) {
        const period = dateOnly(startsOn).slice(0, 7);
        for (const charge of charges) {
          if (charge.periodStartsOn.slice(0, 7) === period) {
            charge.sourceKey = charge.sourceKey.replace(`rent:${period}:`, `rent:${period}:continuation:`);
          }
        }
      }
      const updated = await tx.lease.updateMany({
        where: {
          id: leaseId,
          organizationId,
          revision: lease.revision,
          rentGeneratedThrough: lease.rentGeneratedThrough,
        },
        data: { rentGeneratedThrough: endsOn, rentGenerationFailure: null },
      });
      if (updated.count !== 1) throw new Error("Lease changed while generating rent. Retry the operation.");
      const created = await createLeaseRentInvoices(tx, {
        organizationId,
        leaseId,
        propertyId: lease.propertyId,
        currencyCode: lease.currencyCode ?? lease.organization.currencyCode,
        item: rentCharge.name,
        description: rentCharge.description,
        billingRevision: lease.revision,
        today,
        charges,
      });
      for (const invoice of created) {
        await tx.activityEvent.create({
          data: {
            organizationId,
            subjectType: ActivitySubjectType.invoice,
            subjectId: invoice.id,
            subjectLabel: `Invoice ${invoice.invoiceNumber}`,
            subjectReference: formatInvoiceNumber(invoice.invoiceNumber),
            propertyId: lease.propertyId,
            action: "invoice.created",
          },
        });
      }
      await recordRentRecovery(tx, lease);
      return true;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
}

function generationFailure(error: unknown) {
  if (!(error instanceof Error)) return "Rent generation failed. Retry or contact support.";
  const safeMessages = [
    "Lease billing details are incomplete. Review the lease before retrying.",
    "Configure a rent charge before retrying.",
    "The rent schedule length is invalid.",
    "Rent schedule history needs review before automatic generation.",
    "Rent schedule residents need review before automatic generation.",
    "Rent schedule periods need review before automatic generation.",
    "Rent schedule history is too large to initialize.",
    "Rent schedule has missing or conflicting invoices and needs review.",
    "Rent schedule has a partial or conflicting period and needs review.",
    "The last billed period is partial and needs review.",
    "Earlier billing terms need review before rent can be generated.",
    "Existing invoices overlap the next rent period. Reconcile them before retrying.",
    "Resident changes during the generation period need review.",
  ];
  return safeMessages.includes(error.message) ? error.message : "Rent generation failed. Retry or contact support.";
}

export async function reconcileRentSchedules(
  prisma: PrismaClient,
  now = new Date(),
  target?: { organizationId: number; leaseId: number },
) {
  let afterId = 0;
  while (true) {
    const leases = await prisma.lease.findMany({
      where: {
        id: { gt: afterId, ...(target ? { equals: target.leaseId } : {}) },
        ...(target ? { organizationId: target.organizationId } : {}),
        status: { in: statuses },
        OR: [
          { termType: "month_to_month", endsOn: null },
          { termType: "fixed", continueMonthToMonthAfterEnd: true },
        ],
      },
      select: {
        id: true,
        organizationId: true,
        revision: true,
        rentGeneratedThrough: true,
        rentGenerationFailure: true,
        propertyId: true,
      },
      orderBy: { id: "asc" },
      take: 100,
    });
    for (const lease of leases) {
      afterId = lease.id;
      let observation = lease;
      try {
        for (let batch = 0; batch < 10; batch += 1) {
          let completed = false;
          for (let attempt = 0; attempt < 3; attempt += 1) {
            try {
              completed = await extendLeaseRentSchedule(prisma, lease.organizationId, lease.id, now);
              break;
            } catch (error) {
              if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034" && attempt < 2)
                continue;
              throw error;
            }
          }
          if (!completed) break;
          const latest = await prisma.lease.findFirst({
            where: { id: lease.id, organizationId: lease.organizationId },
            select: {
              id: true,
              organizationId: true,
              revision: true,
              rentGeneratedThrough: true,
              rentGenerationFailure: true,
              propertyId: true,
            },
          });
          if (!latest) break;
          observation = latest;
        }
      } catch (error) {
        const message = generationFailure(error);
        if (observation.rentGenerationFailure === message) continue;
        await prisma.$transaction(async (tx) => {
          const updated = await tx.lease.updateMany({
            where: {
              id: observation.id,
              organizationId: observation.organizationId,
              revision: observation.revision,
              rentGeneratedThrough: observation.rentGeneratedThrough,
              rentGenerationFailure: observation.rentGenerationFailure,
            },
            data: { rentGenerationFailure: message },
          });
          if (updated.count) {
            await tx.activityEvent.create({
              data: {
                organizationId: observation.organizationId,
                subjectType: ActivitySubjectType.lease,
                subjectId: observation.id,
                subjectLabel: `Lease #${observation.id}`,
                propertyId: observation.propertyId,
                action: "lease.rent_generation_failed",
                metadata: { message },
              },
            });
          }
        });
      }
    }
    if (leases.length < 100) return;
  }
}

export function startRentScheduleReconciler(prisma: PrismaClient, queue: Queue) {
  let stopped = false;
  let running: Promise<void> | null = null;
  let scheduling: Promise<unknown> | null = null;
  const run = () => {
    if (stopped || running) return;
    if (!scheduling) {
      scheduling = queue
        .upsertJobScheduler(
          leaseRentReconciliationJobName,
          { every: 60_000 },
          { name: leaseRentReconciliationJobName, data: {} },
        )
        .catch((error) => console.error("[parcelis] Could not schedule rent reconciliation:", error))
        .finally(() => {
          scheduling = null;
        });
    }
    running = reconcileRentSchedules(prisma)
      .catch((error) => console.error("[parcelis] Rent reconciliation failed:", error))
      .finally(() => {
        running = null;
      });
  };
  const timer = setInterval(run, 5 * 60_000);
  run();
  return async () => {
    stopped = true;
    clearInterval(timer);
    await running;
    await scheduling;
  };
}
