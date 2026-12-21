import { ActivitySubjectType, LeaseStatus, Prisma, recordOutboxEvent, type PrismaClient } from "@parcelis/db";
import { getCalendarDate, getStartOfCalendarDate, outboxEventTypes, syncLeaseReminders } from "@parcelis/jobs";
import {
  getInvoiceCalendarDate,
  planLeaseRentCharges,
  planLeaseRentExtension,
  type LeaseTerminateInput,
} from "@parcelis/schemas";
import { TRPCError } from "@trpc/server";
import { getRolePermissions, requirePermission } from "../modules/permissions";
import { hasRecordedLeaseEnd, leaseEndRecordedAction, recordLeaseActivity } from "./lease-activity";
import { leaseOverlapWhere, leaseRosterWhere } from "./lease-amendments";
import { isLeaseWriteConflict } from "./lease-eligibility";
import { createLeaseRentInvoices } from "@parcelis/db";
import { findManuallyEditedInvoice, isProtectedRentInvoice } from "./rent-invoice-protection";

// Helper function to create a TRPCError for stale lease end date conflicts.
function staleEndDate() {
  return new TRPCError({ code: "CONFLICT", message: "The lease or its billing changed. Reload and try again." });
}

function terminationBillingConflict() {
  return new TRPCError({
    code: "BAD_REQUEST",
    message: "A billing review is required before recording this lease end. Reconcile rent for the added periods.",
  });
}

async function extendRentCoverageThroughEnd(
  tx: Prisma.TransactionClient,
  lease: Prisma.LeaseGetPayload<{ include: { organization: { select: { currencyCode: true; timeZone: true } } } }>,
  role: string,
  today: string,
  endDay: string,
  canceled: boolean,
) {
  const continuing = lease.termType === "month_to_month" ? lease.endsOn === null : lease.continueMonthToMonthAfterEnd;
  if (!continuing || canceled) return null;
  if (lease.propertyId === null || lease.monthlyRentCents === null || !lease.billingResponsibility) return null;

  let coveredThrough = lease.rentGeneratedThrough;
  if (!coveredThrough) {
    const lastInvoice = await tx.invoice.findFirst({
      where: {
        organizationId: lease.organizationId,
        leaseId: lease.id,
        isSecurityDeposit: false,
        sourceKey: { startsWith: "rent:" },
        status: { not: "void" },
      },
      orderBy: { periodEndsOn: "desc" },
      select: { periodEndsOn: true },
    });
    coveredThrough = lastInvoice?.periodEndsOn ?? null;
  }
  if (!coveredThrough) return null;
  const coveredDay = coveredThrough.toISOString().slice(0, 10);
  if (coveredDay >= endDay) return null;

  const nextDay = new Date(coveredThrough);
  nextDay.setUTCDate(nextDay.getUTCDate() + 1);
  const nextDayText = nextDay.toISOString().slice(0, 10);
  const startDay = lease.startsOn?.toISOString().slice(0, 10) ?? today;
  const billingDate = today < startDay ? startDay : today;
  if (lease.amendmentEffectiveOn && nextDayText < lease.amendmentEffectiveOn.toISOString().slice(0, 10)) {
    throw terminationBillingConflict();
  }

  const tenants = await tx.leaseTenant.findMany({
    where: { organizationId: lease.organizationId, leaseId: lease.id, ...leaseRosterWhere(billingDate) },
    orderBy: { tenantId: "asc" },
  });
  let charges: ReturnType<typeof planLeaseRentExtension>;
  try {
    charges = planLeaseRentExtension({
      startsOn: nextDayText,
      endsOn: endDay,
      monthlyRentCents: lease.monthlyRentCents,
      rentDueDay: lease.rentDueDay,
      billingResponsibility: lease.billingResponsibility,
      tenantIds: tenants.map(({ tenantId }) => tenantId),
      tenantAllocations:
        lease.billingResponsibility === "individual"
          ? tenants.map(({ tenantId, rentShareCents }) => ({ tenantId, rentShareCents: rentShareCents ?? 0 }))
          : [],
    });
  } catch {
    throw terminationBillingConflict();
  }
  if (!charges.length) return null;

  if (coveredDay.slice(0, 7) === nextDayText.slice(0, 7)) {
    const period = nextDayText.slice(0, 7);
    for (const charge of charges) {
      if (charge.periodStartsOn.slice(0, 7) === period) {
        charge.sourceKey = charge.sourceKey.replace(`rent:${period}:`, `rent:${period}:continuation:`);
      }
    }
  }

  const rangeStart = new Date(`${nextDayText}T00:00:00.000Z`);
  const rangeEnd = new Date(`${endDay}T00:00:00.000Z`);
  const existing = await tx.invoice.findMany({
    where: {
      organizationId: lease.organizationId,
      leaseId: lease.id,
      isSecurityDeposit: false,
      periodStartsOn: { lte: rangeEnd },
      periodEndsOn: { gte: rangeStart },
    },
    select: { id: true, sourceKey: true, periodStartsOn: true, periodEndsOn: true, status: true },
  });
  const missing: typeof charges = [];
  for (const charge of charges) {
    const match = existing.find(({ sourceKey }) => sourceKey === charge.sourceKey);
    if (match) {
      if (match.status === "void") throw terminationBillingConflict();
      continue;
    }
    if (
      existing.some(
        ({ periodStartsOn, periodEndsOn }) =>
          periodStartsOn.toISOString().slice(0, 10) <= charge.periodEndsOn &&
          periodEndsOn.toISOString().slice(0, 10) >= charge.periodStartsOn,
      )
    ) {
      throw terminationBillingConflict();
    }
    missing.push(charge);
  }

  if (missing.length) {
    await requirePermission(tx, role, "invoices", "create");
    const rentCharge = await tx.invoiceCharge.findFirst({
      where: {
        organizationId: lease.organizationId,
        ...(lease.rentChargeId ? { id: lease.rentChargeId } : { isDefault: true }),
      },
    });
    if (!rentCharge) throw terminationBillingConflict();
    await createLeaseRentInvoices(tx, {
      organizationId: lease.organizationId,
      leaseId: lease.id,
      propertyId: lease.propertyId,
      currencyCode: lease.currencyCode ?? lease.organization.currencyCode ?? "USD",
      item: rentCharge.name,
      description: rentCharge.description,
      billingRevision: lease.revision + 1,
      today,
      charges: missing,
    });
  }

  const last = charges[charges.length - 1]!;
  return new Date(`${last.periodEndsOn}T00:00:00.000Z`);
}

async function reconcileCorrectedEndBilling(
  tx: Prisma.TransactionClient,
  lease: Prisma.LeaseGetPayload<{ include: { organization: { select: { currencyCode: true; timeZone: true } } } }>,
  role: string,
  startsOn: Date,
  oldEnd: Date,
  newEnd: Date,
  today: string,
) {
  const oldDay = oldEnd.toISOString().slice(0, 10);
  const newDay = newEnd.toISOString().slice(0, 10);
  const oldMonth = oldDay.slice(0, 7);
  const month = newDay.slice(0, 7);

  const billingConflict = () =>
    new TRPCError({
      code: "BAD_REQUEST",
      message: "A billing review is required before moving the lease end. Reconcile rent for the added periods.",
    });
  const { monthlyRentCents } = lease;
  if (lease.propertyId === null || monthlyRentCents === null) throw billingConflict();
  const startDate = startsOn.toISOString().slice(0, 10);
  const tenants = await tx.leaseTenant.findMany({
    where: {
      organizationId: lease.organizationId,
      leaseId: lease.id,
      ...leaseRosterWhere(today < startDate ? startDate : today),
    },
    orderBy: { tenantId: "asc" },
  });
  const charges = (() => {
    try {
      return planLeaseRentCharges({
        startsOn: startDate,
        endsOn: newDay,
        monthlyRentCents,
        rentDueDay: lease.rentDueDay,
        billingResponsibility: lease.billingResponsibility ?? "joint",
        tenantIds: tenants.map(({ tenantId }) => tenantId),
        tenantAllocations: tenants.flatMap(({ tenantId, rentShareCents, depositShareCents }) =>
          rentShareCents === null ? [] : [{ tenantId, rentShareCents, depositShareCents: depositShareCents ?? 0 }],
        ),
      }).filter(({ periodStartsOn }) => periodStartsOn.slice(0, 7) >= oldMonth);
    } catch {
      throw billingConflict();
    }
  })();
  const previousCharges = charges.filter(
    (charge) => charge.periodStartsOn.startsWith(oldMonth) && charge.periodEndsOn > oldDay,
  );
  const [previousCharge] = previousCharges;
  if (previousCharge) {
    const firstAddedDayEnd = new Date(oldDay);
    firstAddedDayEnd.setUTCDate(firstAddedDayEnd.getUTCDate() + 1);
    firstAddedDayEnd.setUTCHours(23, 59, 59, 999);
    const covered = await tx.invoice.count({
      where: {
        organizationId: lease.organizationId,
        leaseId: lease.id,
        isSecurityDeposit: false,
        status: { not: "void" },
        sourceKey: { in: previousCharges.map(({ sourceKey }) => sourceKey) },
        periodStartsOn: { lte: firstAddedDayEnd },
        periodEndsOn: { gte: new Date(previousCharge.periodEndsOn) },
      },
    });
    if (covered !== previousCharges.length) throw billingConflict();
  }
  if (oldMonth === month) return;

  const firstNewMonth = new Date(`${oldMonth}-01`);
  firstNewMonth.setUTCMonth(firstNewMonth.getUTCMonth() + 1);
  const desired = new Map(
    charges
      .filter(({ periodStartsOn }) => periodStartsOn.slice(0, 7) > oldMonth)
      .map((charge) => [charge.sourceKey, charge]),
  );
  const invoices = await tx.invoice.findMany({
    where: {
      organizationId: lease.organizationId,
      leaseId: lease.id,
      isSecurityDeposit: false,
      periodStartsOn: { gte: firstNewMonth, lte: new Date(`${newDay}T23:59:59.999Z`) },
    },
    include: {
      _count: { select: { payments: true, notes: true } },
      recipients: { select: { tenantId: true }, orderBy: { tenantId: "asc" } },
    },
  });
  const restore = invoices.filter(({ status }) => status === "void");
  const restoreIds = restore.map(({ id }) => id);
  const cutoff = getCalendarDate(new Date(), lease.organization.timeZone);
  if (restoreIds.length) {
    await requirePermission(tx, role, "invoices", "edit");
    const recordedEnds = await tx.activityEvent.findMany({
      where: {
        organizationId: lease.organizationId,
        subjectType: ActivitySubjectType.lease,
        subjectId: lease.id,
        action: leaseEndRecordedAction,
      },
      select: { metadata: true },
    });
    const recordedVoids = new Set(
      recordedEnds.flatMap(({ metadata }) =>
        metadata && typeof metadata === "object" && !Array.isArray(metadata) && Array.isArray(metadata.voidedInvoiceIds)
          ? metadata.voidedInvoiceIds
          : [],
      ),
    );
    if (
      restore.some(
        (invoice) =>
          !recordedVoids.has(invoice.id) ||
          invoice.balanceCents !== 0 ||
          isProtectedRentInvoice({ ...invoice, status: "open", balanceCents: invoice.amountCents }, cutoff),
      ) ||
      (await findManuallyEditedInvoice(tx, lease.organizationId, restoreIds))
    ) {
      throw billingConflict();
    }
  }
  for (const invoice of invoices) {
    const charge = desired.get(invoice.sourceKey ?? "");
    if (
      !charge ||
      invoice.tenantId !== charge.primaryTenantId ||
      invoice.recipients.length !== charge.recipientTenantIds.length ||
      invoice.recipients.some(({ tenantId }, index) => tenantId !== charge.recipientTenantIds[index]) ||
      (charge.periodStartsOn.slice(0, 7) !== month &&
        (invoice.amountCents !== charge.amountCents ||
          invoice.periodEndsOn.toISOString().slice(0, 10) !== charge.periodEndsOn ||
          (invoice.status === "void" && getInvoiceCalendarDate(invoice.dueOn) !== charge.dueOn)))
    ) {
      throw billingConflict();
    }
    desired.delete(charge.sourceKey);
  }
  if ([...desired.values()].some(({ dueOn }) => dueOn <= cutoff)) throw billingConflict();
  for (const invoice of restore) {
    const writeCutoff = getCalendarDate(new Date(), lease.organization.timeZone);
    const restored = await tx.invoice.updateMany({
      where: {
        id: invoice.id,
        organizationId: lease.organizationId,
        status: "void",
        dueOn: { gt: new Date(`${writeCutoff}T23:59:59.999Z`) },
      },
      data: { status: invoice.amountCents === 0 ? "paid" : "open", balanceCents: invoice.amountCents },
    });
    if (restored.count !== 1) throw staleEndDate();
  }
  if (desired.size) {
    await requirePermission(tx, role, "invoices", "create");
    const rentCharge = await tx.invoiceCharge.findFirst({
      where: {
        organizationId: lease.organizationId,
        ...(lease.rentChargeId ? { id: lease.rentChargeId } : { isDefault: true }),
      },
    });
    if (!rentCharge) throw billingConflict();
    const charges = [...desired.values()];
    const billingDate = getCalendarDate(new Date(), lease.organization.timeZone);
    if (charges.some(({ dueOn }) => dueOn <= billingDate)) throw staleEndDate();
    await createLeaseRentInvoices(tx, {
      organizationId: lease.organizationId,
      leaseId: lease.id,
      propertyId: lease.propertyId,
      currencyCode: lease.currencyCode ?? lease.organization.currencyCode ?? "USD",
      item: rentCharge.name,
      description: rentCharge.description,
      billingRevision: lease.revision + 1,
      today: billingDate,
      charges,
    });
  }
}

// Applies the lease end date, performing necessary validations and recording the activity.
async function applyLeaseEndDate(
  tx: Prisma.TransactionClient,
  organizationId: number,
  actor: { id: string | number; name: string; role: string },
  input: LeaseTerminateInput,
) {
  // Fetch the lease and its organization time zone for validation and activity recording.
  const lease = await tx.lease.findFirst({
    where: { id: input.id, organizationId },
    include: { organization: { select: { timeZone: true, currencyCode: true } } },
  });
  if (!lease) throw new TRPCError({ code: "NOT_FOUND", message: "Lease not found." });

  const endsOn = input.endsOn.toISOString();
  if (lease.revision !== input.expectedRevision) {
    const prior = await tx.activityEvent.findFirst({
      where: {
        organizationId,
        subjectType: ActivitySubjectType.lease,
        subjectId: lease.id,
        actorId: String(actor.id),
        action: leaseEndRecordedAction,
        metadata: { path: ["expectedRevision"], equals: input.expectedRevision },
      },
      select: { metadata: true },
    });
    const metadata = prior?.metadata;
    if (
      metadata &&
      typeof metadata === "object" &&
      !Array.isArray(metadata) &&
      metadata.endsOn === endsOn &&
      metadata.reason === input.reason &&
      metadata.finalPeriodPolicy === input.finalPeriodPolicy
    ) {
      return { id: lease.id };
    }
    throw staleEndDate();
  }

  if (lease.archivedAt || lease.status === LeaseStatus.ended || lease.status === LeaseStatus.draft) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Select a scheduled, active, or on-notice lease." });
  }
  // Ensure the lease end date is not before today unless canceling.
  const today = getCalendarDate(new Date(), lease.organization.timeZone);
  if (lease.amendmentEffectiveOn && lease.amendmentEffectiveOn.toISOString().slice(0, 10) > today) {
    throw new TRPCError({
      code: "CONFLICT",
      message: "A lease amendment is pending. Resolve it before recording the end.",
    });
  }
  // Ensure the lease has not been renewed or extended beyond the proposed end date.
  const renewal = await tx.lease.findFirst({
    where: { organizationId, renewedFromId: lease.id },
    select: { id: true },
  });
  if (renewal) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Resolve the linked renewal before changing the lease end." });
  }
  const oldEnd = lease.endsOn;
  const correcting = oldEnd && !lease.continueMonthToMonthAfterEnd && input.endsOn > oldEnd;
  if (correcting) {
    if (
      oldEnd.toISOString().slice(0, 10) < today ||
      !lease.startsOn ||
      lease.unitId === null ||
      !(await hasRecordedLeaseEnd(tx, lease))
    ) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Only a recorded end that has not passed can be moved later.",
      });
    }
    const overlap = await tx.lease.findFirst({
      where: leaseOverlapWhere(organizationId, lease.unitId, lease.startsOn, input.endsOn, lease.id),
      select: { id: true },
    });
    if (overlap) {
      throw new TRPCError({ code: "CONFLICT", message: "The corrected end overlaps another lease for this unit." });
    }
    await reconcileCorrectedEndBilling(tx, lease, actor.role, lease.startsOn, oldEnd, input.endsOn, today);
  }

  const startsOn = lease.startsOn?.toISOString().slice(0, 10);
  const lastDay = endsOn.slice(0, 10);
  const scheduled = lease.status === LeaseStatus.scheduled;
  const beforeStart = startsOn !== undefined && lastDay < startsOn;
  const canceled = scheduled && beforeStart && startsOn > today;
  if (beforeStart && !canceled) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "The end date can precede the lease start only when canceling before move-in.",
    });
  }
  const endsImmediately = canceled || lastDay < today;
  const status = endsImmediately ? LeaseStatus.ended : scheduled ? LeaseStatus.scheduled : LeaseStatus.notice;
  const outcome = canceled ? "cancellation" : endsImmediately ? "termination" : "notice";
  const extendedThrough = await extendRentCoverageThroughEnd(tx, lease, actor.role, today, lastDay, canceled);

  const futureInvoices = await tx.invoice.findMany({
    where: {
      organizationId,
      leaseId: lease.id,
      isSecurityDeposit: false,
      sourceKey: { startsWith: "rent:" },
      status: { not: "void" },
      ...(canceled ? {} : { periodStartsOn: { gt: input.endsOn } }),
    },
    include: { _count: { select: { payments: true, notes: true } } },
    orderBy: { id: "asc" },
  });
  const voidedInvoiceIds = futureInvoices.map(({ id }) => id);
  if (voidedInvoiceIds.length) {
    await requirePermission(tx, actor.role, "invoices", "edit");
    const billingCutoffDate = getCalendarDate(new Date(), lease.organization.timeZone);
    const protectedInvoice = futureInvoices.find((invoice) => isProtectedRentInvoice(invoice, billingCutoffDate));
    const manuallyEdited = protectedInvoice
      ? null
      : await findManuallyEditedInvoice(tx, organizationId, voidedInvoiceIds);
    const blocked = protectedInvoice ?? futureInvoices.find(({ id }) => id === manuallyEdited?.subjectId);
    if (blocked) {
      const { invoices } = await getRolePermissions(tx, actor.role);
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: invoices.view
          ? `Invoice #${blocked.invoiceNumber} has protected billing history. Keep the lease through that billed period or reconcile the invoice before changing the lease end.`
          : "Changing the lease end is blocked by protected billing history. Ask a user with invoice access to reconcile the invoice or keep the lease through that billed period.",
      });
    }
    const writeCutoff = getCalendarDate(new Date(), lease.organization.timeZone);
    const voided = await tx.invoice.updateMany({
      where: {
        organizationId,
        leaseId: lease.id,
        id: { in: voidedInvoiceIds },
        issuedAt: null,
        dueOn: { gt: new Date(`${writeCutoff}T23:59:59.999Z`) },
        payments: { none: {} },
        notes: { none: {} },
      },
      data: { status: "void", balanceCents: 0 },
    });
    if (voided.count !== voidedInvoiceIds.length) throw staleEndDate();
    await tx.activityEvent.createMany({
      data: futureInvoices.map((invoice) => ({
        organizationId,
        subjectType: ActivitySubjectType.invoice,
        subjectId: invoice.id,
        subjectLabel: `Invoice #${invoice.invoiceNumber}`,
        propertyId: invoice.propertyId,
        action: "invoice.voided",
        actorId: String(actor.id),
        actorLabel: actor.name,
        metadata: { reason: "Lease termination", leaseId: lease.id, outcome },
      })),
    });
  }

  if (correcting && oldEnd.toISOString().slice(0, 10) < getCalendarDate(new Date(), lease.organization.timeZone)) {
    throw staleEndDate();
  }
  const updated = await tx.lease.updateMany({
    where: { id: lease.id, organizationId, revision: input.expectedRevision, status: lease.status, archivedAt: null },
    data: {
      endsOn: input.endsOn,
      termType: "fixed",
      continueMonthToMonthAfterEnd: false,
      status,
      revision: { increment: 1 },
      ...(extendedThrough ? { rentGeneratedThrough: extendedThrough } : {}),
    },
  });
  if (updated.count !== 1) throw staleEndDate();
  if (endsImmediately && !scheduled) {
    const released =
      lease.propertyId === null
        ? null
        : await tx.property.updateMany({
            where: { id: lease.propertyId, organizationId, occupiedUnits: { gt: 0 } },
            data: { occupiedUnits: { decrement: 1 } },
          });
    if (released?.count !== 1) {
      throw new TRPCError({
        code: "CONFLICT",
        message: "Occupancy is inconsistent. Reload before changing the lease end.",
      });
    }
  }
  if (!endsImmediately) {
    const dayAfterEnd = new Date(input.endsOn);
    dayAfterEnd.setUTCDate(dayAfterEnd.getUTCDate() + 1);
    await recordOutboxEvent(tx, {
      organizationId,
      eventType: outboxEventTypes.leaseExpiration,
      schemaVersion: 1,
      payload: { organizationId, leaseId: lease.id },
      idempotencyKey: `lease:${lease.id}:expire:revision:${lease.revision + 1}`,
      availableAt: getStartOfCalendarDate(dayAfterEnd.toISOString().slice(0, 10), lease.organization.timeZone),
    });
  }
  await recordLeaseActivity(tx, lease, actor, leaseEndRecordedAction, {
    expectedRevision: input.expectedRevision,
    previousStatus: lease.status,
    nextStatus: status,
    outcome,
    reason: input.reason,
    endsOn,
    previousEndsOn: lease.endsOn?.toISOString() ?? null,
    finalPeriodPolicy: input.finalPeriodPolicy,
    voidedInvoiceIds,
  });
  await syncLeaseReminders(tx, { organizationId, leaseId: lease.id });
  return { id: lease.id };
}

export async function recordLeaseEndDate(
  prisma: PrismaClient,
  organizationId: number,
  actor: { id: string | number; name: string; role: string },
  input: LeaseTerminateInput,
) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await prisma.$transaction((tx) => applyLeaseEndDate(tx, organizationId, actor, input), {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      });
    } catch (error) {
      if (!isLeaseWriteConflict(error)) throw error;
    }
  }
  throw staleEndDate();
}
