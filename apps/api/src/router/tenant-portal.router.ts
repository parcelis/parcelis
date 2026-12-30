import { router, tenantProcedure } from "./trpc";

export const tenantPortalRouter = router({
  overview: tenantProcedure.query(async ({ ctx }) => {
    const profiles = await ctx.prisma.tenant.findMany({
      where: {
        portalAccountId: ctx.tenantSession.accountId,
        accountStatus: "activated",
        archivedAt: null,
      },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        organization: { select: { name: true } },
      },
      orderBy: [{ organization: { name: "asc" } }, { id: "asc" }],
    });
    return { name: ctx.tenantSession.name, profiles };
  }),
});
