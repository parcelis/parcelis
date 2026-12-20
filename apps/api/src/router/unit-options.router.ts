import { organizationApiProcedure, router } from "./trpc";

export const unitOptionsRouter = router({
  /** Lists the available utility and amenity options for units. */
  list: organizationApiProcedure.query(async ({ ctx }) => {
    const [utilities, amenityTypes] = await Promise.all([
      ctx.prisma.utilityType.findMany({
        where: { organizationId: ctx.organizationScope.organizationId },
        orderBy: [{ sortOrder: "asc" }, { label: "asc" }],
        select: { id: true, label: true, sortOrder: true },
      }),
      ctx.prisma.amenityType.findMany({
        where: { organizationId: ctx.organizationScope.organizationId },
        orderBy: [{ sortOrder: "asc" }, { label: "asc" }],
        select: { id: true, label: true, sortOrder: true },
      }),
    ]);

    return { utilities, amenityTypes };
  }),
});
