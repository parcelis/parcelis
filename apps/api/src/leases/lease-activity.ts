import { ActivitySubjectType, type Lease, type Prisma } from "@parcelis/db";

export const leaseEndRecordedAction = "lease.termination_recorded";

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
  lease: Pick<Lease, "id" | "organizationId" | "status" | "endsOn">,
) {
  if (lease.status === "notice") return true;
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
