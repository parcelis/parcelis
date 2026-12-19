import { ActivitySubjectType, Prisma, type PrismaClient } from "@parcelis/db";

import { leaseAmendmentInputSchema } from "@parcelis/schemas";

import { TRPCError } from "@trpc/server";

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

export function redactLeaseEventInvoices<T extends { action: string; metadata: Prisma.JsonValue }>(event: T): T {
  const metadata = event.metadata;
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return event;
  if (event.action === "lease.termination_recorded") {
    const { voidedInvoiceIds: _voidedInvoiceIds, ...visibleMetadata } = metadata;
    return { ...event, metadata: visibleMetadata };
  }
  if (event.action !== "lease.amended") return event;
  const { invoices: _invoices, ...visibleMetadata } = metadata;
  return { ...event, metadata: visibleMetadata };
}

const leaseAmendmentTermsSchema = leaseAmendmentInputSchema.pick({
  endsOn: true,
  monthlyRentCents: true,
  rentDueDay: true,
  billingResponsibility: true,
  tenantIds: true,
  tenantAllocations: true,
});
