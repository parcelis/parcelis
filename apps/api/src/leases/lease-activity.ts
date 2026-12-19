import { ActivitySubjectType, LeaseStatus, type Lease, type Prisma } from "@parcelis/db";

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
