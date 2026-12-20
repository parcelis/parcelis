import { Prisma, type Property, type Tenant } from "@parcelis/db";
import { TRPCError } from "@trpc/server";

type LeaseLocation = { propertyId: number; unitId: number | null; updatesOccupancy?: boolean };

export function isLeaseWriteConflict(error: unknown) {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
  const adapterError = error.meta?.driverAdapterError as { cause?: { kind?: string } } | undefined;
  return error.code === "P2034" || (error.code === "P2010" && adapterError?.cause?.kind === "TransactionWriteConflict");
}

export async function requireLeaseLocation(
  tx: Prisma.TransactionClient,
  organizationId: number,
  { propertyId, unitId, updatesOccupancy }: LeaseLocation,
) {
  // Hold locks that conflict with archive writes until the lease transaction commits.
  const [property] = await tx.$queryRaw<Pick<Property, "status" | "occupiedUnits">[]>`
    SELECT "status", "occupiedUnits" FROM "Property"
    WHERE "organizationId" = ${organizationId} AND "id" = ${propertyId}
    ${updatesOccupancy ? Prisma.sql`FOR NO KEY UPDATE` : Prisma.sql`FOR SHARE`}
  `;
  if (!property) throw new TRPCError({ code: "NOT_FOUND", message: "Property not found." });
  if (property.status === "archived") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Unarchive this property or choose another property before creating or finalizing a lease.",
    });
  }
  if (unitId !== null) {
    const [unit] = await tx.$queryRaw<{ archivedAt: Date | null }[]>`
      SELECT "archivedAt" FROM "Unit" WHERE "propertyId" = ${propertyId} AND "id" = ${unitId} FOR SHARE
    `;
    if (!unit) throw new TRPCError({ code: "NOT_FOUND", message: "Unit not found on this property." });
    if (unit.archivedAt) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Unarchive this unit or choose another unit before creating or finalizing a lease.",
      });
    }
  }
  return property;
}

export async function requireLeaseResidents(tx: Prisma.TransactionClient, organizationId: number, tenantIds: number[]) {
  if (!tenantIds.length) return;
  const tenants = await tx.$queryRaw<Pick<Tenant, "archivedAt">[]>`
    SELECT "archivedAt" FROM "Tenant"
    WHERE "organizationId" = ${organizationId} AND "id" IN (${Prisma.join(tenantIds)})
    ORDER BY "id" FOR SHARE
  `;
  if (tenants.length !== tenantIds.length) {
    throw new TRPCError({ code: "NOT_FOUND", message: "One or more residents not found." });
  }
  if (tenants.some(({ archivedAt }) => archivedAt)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Unarchive or replace the archived residents before creating or finalizing a lease.",
    });
  }
}
