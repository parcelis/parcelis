import { updateAmenityInputSchema } from "@parcelis/schemas";
import { organizationApiProcedure, router } from "./trpc";

export const amenitiesRouter = router({
  /** Lists the available amenity options. */
  list: organizationApiProcedure.query(({ ctx }) =>
    ctx.prisma.amenityType.findMany({
      where: { organizationId: ctx.organizationScope.organizationId },
      orderBy: [{ sortOrder: "asc" }, { label: "asc" }],
      select: { id: true, label: true, sortOrder: true },
    }),
  ),
  /** Updates an amenity option. */
  update: organizationApiProcedure.input(updateAmenityInputSchema).mutation(async ({ ctx, input }) => {
    await ctx.prisma.amenityType.findFirstOrThrow({
      where: { id: input.id, organizationId: ctx.organizationScope.organizationId },
    });
    return ctx.prisma.amenityType.update({
      where: { id: input.id },
      data: { label: input.label, sortOrder: input.sortOrder },
      select: { id: true, label: true, sortOrder: true },
    });
  }),
});
