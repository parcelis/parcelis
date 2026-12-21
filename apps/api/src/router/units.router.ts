import { changeUnitArchiveState } from "../units/unit-lifecycle";
import {
  createUnitInputSchema,
  listUnitsInputSchema,
  unitByIdInputSchema,
  updateUnitInputSchema,
} from "@parcelis/schemas";
import { Prisma } from "@parcelis/db";
import { TRPCError } from "@trpc/server";
import { requirePrincipalPermission } from "../modules/permissions";
import { router } from "./trpc";
import {
  getUnitCreateData,
  getUnitUpdateData,
  serializeUnit,
  validateUnitOptionIds,
} from "../units/unit-serialization";
import { principalPermissionProcedure } from "./procedures";

export const unitsRouter = router({
  /** Lists units, optionally filtered to a property. */
  list: principalPermissionProcedure("units", "view")
    .input(listUnitsInputSchema)
    .query(async ({ ctx, input }) => {
      const units = await ctx.prisma.unit.findMany({
        where: {
          property: { organizationId: ctx.organizationScope.organizationId },
          ...(input.archived === "all" ? {} : { archivedAt: input.archived === "archived" ? { not: null } : null }),
          ...(input.propertyId ? { propertyId: input.propertyId } : {}),
        },
        orderBy: [{ propertyId: "asc" }, { createdAt: "asc" }],
        include: {
          amenities: {
            select: { option: { select: { id: true, label: true } } },
          },
          utilities: {
            select: { option: { select: { id: true, label: true } } },
          },
        },
      });

      return units.map(serializeUnit);
    }),
  /** Returns a unit by its ID. */
  byId: principalPermissionProcedure("units", "view")
    .input(unitByIdInputSchema)
    .query(async ({ ctx, input }) => {
      const unit = await ctx.prisma.unit.findFirst({
        where: { id: input.id, property: { organizationId: ctx.organizationScope.organizationId } },
        include: {
          amenities: {
            select: { option: { select: { id: true, label: true } } },
          },
          utilities: {
            select: { option: { select: { id: true, label: true } } },
          },
        },
      });

      if (!unit && ctx.transport === "rest") throw new TRPCError({ code: "NOT_FOUND", message: "Unit not found." });
      return unit ? serializeUnit(unit) : null;
    }),
  /** Creates a unit for a property. */
  create: principalPermissionProcedure("units", "create")
    .input(createUnitInputSchema)
    .mutation(async ({ ctx, input }) => {
      await requirePrincipalPermission(ctx, "properties", "view");
      const { propertyId, ...unitDetails } = input;
      await ctx.prisma.property.findFirstOrThrow({
        where: { id: propertyId, organizationId: ctx.organizationScope.organizationId },
      });
      await validateUnitOptionIds(ctx.prisma, ctx.organizationScope.organizationId, [unitDetails]);

      return ctx.prisma.unit
        .create({
          data: getUnitCreateData(propertyId, unitDetails),
          include: {
            amenities: {
              select: { option: { select: { id: true, label: true } } },
            },
            utilities: {
              select: { option: { select: { id: true, label: true } } },
            },
          },
        })
        .then(serializeUnit);
    }),
  /** Updates a unit by its ID. */
  update: principalPermissionProcedure("units", "edit")
    .input(updateUnitInputSchema)
    .mutation(async ({ ctx, input }) => {
      await ctx.prisma.unit.findFirstOrThrow({
        where: { id: input.id, property: { organizationId: ctx.organizationScope.organizationId } },
      });
      await validateUnitOptionIds(ctx.prisma, ctx.organizationScope.organizationId, [input]);
      const unit = await ctx.prisma.$transaction(async (tx) => {
        await tx.unitUtility.deleteMany({ where: { unitId: input.id } });
        await tx.unitAmenity.deleteMany({ where: { unitId: input.id } });

        return tx.unit.update({
          where: { id: input.id },
          data: getUnitUpdateData(input),
          include: {
            amenities: {
              select: { option: { select: { id: true, label: true } } },
            },
            utilities: {
              select: { option: { select: { id: true, label: true } } },
            },
          },
        });
      });

      return serializeUnit(unit);
    }),
  /** Archives a unit while preserving all existing obligations and history. */
  archive: principalPermissionProcedure("units", "archive")
    .input(unitByIdInputSchema)
    .mutation(async ({ ctx, input }) =>
      serializeUnit(await changeUnitArchiveState(ctx.prisma, ctx.organizationScope.organizationId, input.id, true)),
    ),
  /** Restores a unit to operational views and new lease selectors. */
  reactivate: principalPermissionProcedure("units", "archive")
    .input(unitByIdInputSchema)
    .mutation(async ({ ctx, input }) =>
      serializeUnit(await changeUnitArchiveState(ctx.prisma, ctx.organizationScope.organizationId, input.id, false)),
    ),
  /** Deletes a unit without lease, maintenance, or note history. */
  delete: principalPermissionProcedure("units", "delete")
    .input(unitByIdInputSchema)
    .mutation(async ({ ctx, input }) => {
      try {
        const unit = await ctx.prisma.$transaction(
          async (tx) => {
            const unit = await tx.unit.findFirstOrThrow({
              where: { id: input.id, property: { organizationId: ctx.organizationScope.organizationId } },
              include: {
                amenities: {
                  select: { option: { select: { id: true, label: true } } },
                },
                utilities: {
                  select: { option: { select: { id: true, label: true } } },
                },
              },
            });

            const [lease, maintenanceTicket, note] = await Promise.all([
              tx.lease.findFirst({ where: { unitId: input.id }, select: { id: true } }),
              tx.maintenanceTicketUnit.findFirst({ where: { unitId: input.id }, select: { ticketId: true } }),
              tx.note.findFirst({ where: { unitId: input.id }, select: { id: true } }),
            ]);
            if (lease || maintenanceTicket || note) {
              throw new TRPCError({
                code: "CONFLICT",
                message: "Units with history cannot be deleted. Archive the unit to preserve its records.",
              });
            }

            await tx.unit.delete({ where: { id: input.id } });

            return unit;
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );

        return serializeUnit(unit);
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
          throw new TRPCError({ code: "CONFLICT", message: "The unit changed. Please try again." });
        }
        throw error;
      }
    }),
});
