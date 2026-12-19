import { organizationProcedure as publicProcedure, router } from "./trpc";

export const landlordsRouter = router({
  list: publicProcedure.query(({ ctx }) =>
    ctx.prisma.landlord.findMany({
      where: { organizationId: ctx.organization.organizationId },
      orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
      select: { id: true, firstName: true, lastName: true, email: true },
    }),
  ),
});
