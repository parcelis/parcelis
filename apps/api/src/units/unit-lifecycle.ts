import { Prisma, type PrismaClient } from "@parcelis/db";
import { TRPCError } from "@trpc/server";

export async function requireAvailableLeaseUnit(tx: Prisma.TransactionClient, where: Prisma.UnitWhereInput) {
  const unit = await tx.unit.findFirstOrThrow({ where });
  if (unit.archivedAt) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Unarchive this unit before creating or finalizing a lease.",
    });
  }
  return unit;
}

export async function changeUnitArchiveState(
  prisma: PrismaClient,
  organizationId: number,
  id: number,
  archive: boolean,
) {
  try {
    return await prisma.$transaction(
      async (tx) => {
        const unit = await tx.unit.findFirst({
          where: { id, property: { organizationId } },
          include: {
            amenities: { select: { option: { select: { id: true, label: true } } } },
            utilities: { select: { option: { select: { id: true, label: true } } } },
          },
        });
        if (!unit) throw new TRPCError({ code: "NOT_FOUND", message: "Unit not found." });
        if (Boolean(unit.archivedAt) === archive) return unit;
        return tx.unit.update({
          where: { id, property: { organizationId } },
          data: { archivedAt: archive ? new Date() : null },
          include: {
            amenities: { select: { option: { select: { id: true, label: true } } } },
            utilities: { select: { option: { select: { id: true, label: true } } } },
          },
        });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
      throw new TRPCError({ code: "CONFLICT", message: "The unit changed. Please try again." });
    }
    throw error;
  }
}
