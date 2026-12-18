import { ActivitySubjectType, LeaseStatus, Prisma, recordOutboxEvent, type PrismaClient } from "@parcelis/db";
import { getCalendarDate, getStartOfCalendarDate, outboxEventTypes } from "@parcelis/jobs";
import type { LeaseTerminateInput } from "@parcelis/schemas";
import { TRPCError } from "@trpc/server";
import { getRolePermissions, requirePermission } from "../modules/permissions";
import { leaseEndRecordedAction, recordLeaseActivity } from "./lease-activity";
import { isLeaseWriteConflict } from "./lease-eligibility";
import { findManuallyEditedInvoice, isProtectedRentInvoice } from "./rent-invoice-protection";

// Helper function to create a TRPCError for stale lease end date conflicts.
function staleEndDate() {
  return new TRPCError({ code: "CONFLICT", message: "The lease or its billing changed. Reload and try again." });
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
    include: { organization: { select: { timeZone: true } } },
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
  if (lease.endsOn && !lease.continueMonthToMonthAfterEnd && input.endsOn > lease.endsOn) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "The new end date cannot extend the lease." });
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
    const voided = await tx.invoice.updateMany({
      where: {
        organizationId,
        leaseId: lease.id,
        id: { in: voidedInvoiceIds },
        issuedAt: null,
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
        metadata: { reason: input.reason, leaseId: lease.id, outcome },
      })),
    });
  }

  const updated = await tx.lease.updateMany({
    where: { id: lease.id, organizationId, revision: input.expectedRevision, status: lease.status, archivedAt: null },
    data: {
      endsOn: input.endsOn,
      termType: "fixed",
      continueMonthToMonthAfterEnd: false,
      status,
      revision: { increment: 1 },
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
