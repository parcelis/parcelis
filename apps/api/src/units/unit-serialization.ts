import { UnitType, type PrismaClient } from "@parcelis/db";

import type { UnitDetailsInput } from "@parcelis/schemas";

import { TRPCError } from "@trpc/server";

export function formatUnitType(unitType: UnitDetailsInput["unitType"]) {
  return unitType === "Commercial" ? UnitType.commercial : UnitType.residential;
}

export function getUnitCreateData(propertyId: number, unitDetails: UnitDetailsInput) {
  return {
    propertyId,
    name: unitDetails.name,
    marketRateCents: unitDetails.marketRateCents,
    unitType: formatUnitType(unitDetails.unitType),
    bedrooms: unitDetails.bedrooms,
    bathrooms: unitDetails.bathrooms,
    squareFeet: unitDetails.squareFeet,
    utilities: {
      create: unitDetails.utilityTypeIds.map((optionId) => ({
        option: { connect: { id: optionId } },
      })),
    },
    amenities: {
      create: unitDetails.amenityTypeIds.map((optionId) => ({
        option: { connect: { id: optionId } },
      })),
    },
  };
}

export function getUnitUpdateData(unitDetails: UnitDetailsInput) {
  return {
    name: unitDetails.name,
    marketRateCents: unitDetails.marketRateCents,
    unitType: formatUnitType(unitDetails.unitType),
    bedrooms: unitDetails.bedrooms ?? null,
    bathrooms: unitDetails.bathrooms ?? null,
    squareFeet: unitDetails.squareFeet ?? null,
    utilities: {
      create: unitDetails.utilityTypeIds.map((optionId) => ({
        option: { connect: { id: optionId } },
      })),
    },
    amenities: {
      create: unitDetails.amenityTypeIds.map((optionId) => ({
        option: { connect: { id: optionId } },
      })),
    },
  };
}

export async function validateUnitOptionIds(
  prisma: PrismaClient,
  organizationId: number,
  units: Array<Pick<UnitDetailsInput, "amenityTypeIds" | "utilityTypeIds">>,
) {
  if (
    units.some(
      (unit) =>
        new Set(unit.amenityTypeIds).size !== unit.amenityTypeIds.length ||
        new Set(unit.utilityTypeIds).size !== unit.utilityTypeIds.length,
    )
  ) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "A unit option can only be selected once." });
  }
  const amenityTypeIds = units.flatMap((unit) => unit.amenityTypeIds);
  const utilityTypeIds = units.flatMap((unit) => unit.utilityTypeIds);
  const [amenityCount, utilityCount] = await Promise.all([
    prisma.amenityType.count({ where: { id: { in: amenityTypeIds }, organizationId } }),
    prisma.utilityType.count({ where: { id: { in: utilityTypeIds }, organizationId } }),
  ]);
  if (amenityCount !== new Set(amenityTypeIds).size || utilityCount !== new Set(utilityTypeIds).size) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Selected unit options must belong to the active organization.",
    });
  }
}

export function serializeUnit<
  T extends {
    bathrooms: unknown;
    amenities: Array<{ option: { id: number } }>;
    utilities: Array<{ option: { id: number } }>;
  },
>(unit: T) {
  return {
    ...unit,
    bathrooms: unit.bathrooms === null ? null : Number(unit.bathrooms),
    amenityTypeIds: unit.amenities.map((amenity) => amenity.option.id),
    utilityTypeIds: unit.utilities.map((utility) => utility.option.id),
  };
}
