import { organizationProcedure as publicProcedure, router } from "./trpc";

export const maintenanceCategoriesRouter = router({
  list: publicProcedure.query(({ ctx }) =>
    ctx.prisma.maintenanceCategory.findMany({
      where: { organizationId: ctx.organization.organizationId },
      orderBy: [{ sortOrder: "asc" }, { label: "asc" }],
      select: { id: true, label: true, sortOrder: true },
    }),
  ),
});
