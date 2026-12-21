import { ActivitySubjectType, LeaseStatus, Prisma, type Lease, type PrismaClient } from "@parcelis/db";

import { leaseAmendmentInputSchema } from "@parcelis/schemas";

import { TRPCError } from "@trpc/server";

export const leaseEndRecordedAction = "lease.termination_recorded";
export const leaseFinalizedAction = "lease.finalized";

export async function isLeaseFinalizationRetry(
  tx: Prisma.TransactionClient,
  lease: Pick<Lease, "id" | "organizationId" | "revision" | "status">,
  expectedRevision: number,
) {
  if (
    (lease.status !== LeaseStatus.active && lease.status !== LeaseStatus.scheduled) ||
    lease.revision <= expectedRevision
  ) {
    return false;
  }
  const subject = { organizationId: lease.organizationId, subjectType: ActivitySubjectType.lease, subjectId: lease.id };
  const finalized = await tx.activityEvent.findFirst({
    where: { ...subject, action: leaseFinalizedAction },
    orderBy: { id: "desc" },
    select: { id: true, metadata: true },
  });
  const metadata = finalized?.metadata;
  const recordedRevision =
    metadata &&
    typeof metadata === "object" &&
    !Array.isArray(metadata) &&
    typeof metadata.expectedRevision === "number"
      ? metadata.expectedRevision
      : undefined;
  const unchangedSinceFinalization = lease.revision === expectedRevision + 1;
  if (recordedRevision !== undefined) {
    if (recordedRevision !== expectedRevision) return false;
    if (unchangedSinceFinalization) return true;
  }

  // Older finalizations need an adjacent activation to identify the submitted draft revision.
  if (finalized && lease.status === LeaseStatus.active && lease.revision <= expectedRevision + 2) {
    const [activation, otherEvent] = await tx.activityEvent.findMany({
      where: {
        ...subject,
        id: { gt: finalized.id },
        ...(recordedRevision === undefined ? {} : { action: "lease.activated" }),
      },
      orderBy: { id: "asc" },
      take: 2,
      select: { action: true, metadata: true },
    });
    const transition = activation?.metadata;
    if (
      !otherEvent &&
      activation?.action === "lease.activated" &&
      transition &&
      typeof transition === "object" &&
      !Array.isArray(transition) &&
      transition.previousStatus === LeaseStatus.scheduled &&
      transition.previousRevision === lease.revision - 1
    ) {
      return expectedRevision === lease.revision - 2;
    }
  }
  return unchangedSinceFinalization;
}

export async function recordLeaseActivity(
  tx: Prisma.TransactionClient,
  lease: Pick<Lease, "id" | "organizationId" | "propertyId">,
  actor: { id: string | number; name: string },
  action: string,
  metadata: Prisma.InputJsonObject,
) {
  await tx.activityEvent.create({
    data: {
      organizationId: lease.organizationId,
      subjectType: ActivitySubjectType.lease,
      subjectId: lease.id,
      subjectLabel: `Lease #${lease.id}`,
      propertyId: lease.propertyId,
      actorId: String(actor.id),
      actorLabel: actor.name,
      action,
      metadata,
    },
  });
}

export async function hasRecordedLeaseEnd(
  tx: Prisma.TransactionClient,
  lease: Pick<Lease, "id" | "organizationId" | "endsOn">,
) {
  if (!lease.endsOn) return false;
  return Boolean(
    await tx.activityEvent.findFirst({
      where: {
        organizationId: lease.organizationId,
        subjectType: ActivitySubjectType.lease,
        subjectId: lease.id,
        action: leaseEndRecordedAction,
      },
      select: { id: true },
    }),
  );
}

export async function loadPendingLeaseTerms(
  prisma: Pick<PrismaClient, "activityEvent">,
  organizationId: number,
  date: Date,
  leases: ReadonlyArray<{ id: number; amendmentEffectiveOn: Date | null }>,
) {
  const pending = leases.filter(({ amendmentEffectiveOn }) => amendmentEffectiveOn && amendmentEffectiveOn > date);
  const snapshots = new Map<number, NonNullable<ReturnType<typeof leaseAmendmentTermsSchema.parse>>>();
  if (!pending.length) return snapshots;
  const events = await prisma.activityEvent.findMany({
    where: {
      organizationId,
      subjectType: ActivitySubjectType.lease,
      action: "lease.amended",
      OR: pending.map(({ id, amendmentEffectiveOn }) => ({
        subjectId: id,
        metadata: { path: ["effectiveOn"], equals: amendmentEffectiveOn!.toISOString().slice(0, 10) },
      })),
    },
    select: { subjectId: true, metadata: true },
  });
  for (const { subjectId, metadata } of events) {
    const before = leaseAmendmentTermsSchema.safeParse(
      metadata && typeof metadata === "object" && "before" in metadata ? metadata.before : undefined,
    );
    if (before.success) snapshots.set(subjectId, before.data);
  }
  if (pending.some(({ id }) => !snapshots.has(id))) {
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Could not load the current lease terms." });
  }
  return snapshots;
}

export async function loadProtectedFinalPeriodBilling(
  prisma: Pick<PrismaClient, "activityEvent">,
  organizationId: number,
  month: string,
  leaseIds: number[],
) {
  const billingSchema = leaseAmendmentTermsSchema.pick({ billingResponsibility: true, tenantIds: true });
  const billing = new Map<number, ReturnType<typeof billingSchema.parse> | null>();
  if (!leaseIds.length) return billing;

  const endsRecorded = new Set<number>();
  const events = await prisma.activityEvent.findMany({
    where: {
      organizationId,
      subjectType: ActivitySubjectType.lease,
      subjectId: { in: leaseIds },
      action: { in: [leaseEndRecordedAction, "lease.amended"] },
    },
    orderBy: { id: "asc" },
    select: { subjectId: true, action: true, metadata: true },
  });
  for (const { subjectId, action, metadata } of events) {
    const details = metadata && typeof metadata === "object" && !Array.isArray(metadata) ? metadata : null;
    if (action === leaseEndRecordedAction) {
      if (typeof details?.endsOn === "string" && details.endsOn.slice(0, 7) === month) {
        endsRecorded.add(subjectId);
      } else {
        endsRecorded.delete(subjectId);
        billing.delete(subjectId);
      }
    } else if (endsRecorded.has(subjectId) && !billing.has(subjectId)) {
      // Amendments after the end was recorded leave the final month's billing identity in place.
      const before = billingSchema.safeParse(details?.before);
      billing.set(subjectId, before.success ? before.data : null);
    }
  }
  return billing;
}

export function redactLeaseEventInvoices<T extends { action: string; metadata: Prisma.JsonValue }>(event: T): T {
  const metadata = event.metadata;
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return event;
  const {
    invoices: _invoices,
    voidedInvoiceIds: _voidedInvoiceIds,
    invoiceCount: _invoiceCount,
    rentTotalCents: _rentTotalCents,
    ...visibleMetadata
  } = metadata as Record<string, unknown>;
  return { ...event, metadata: visibleMetadata as Prisma.JsonValue };
}

const leaseAmendmentTermsSchema = leaseAmendmentInputSchema.pick({
  endsOn: true,
  monthlyRentCents: true,
  rentDueDay: true,
  billingResponsibility: true,
  tenantIds: true,
  tenantAllocations: true,
});
