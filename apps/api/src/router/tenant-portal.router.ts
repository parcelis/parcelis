import { acceptTenantPortalInvitationInputSchema, tenantPortalInvitationInputSchema } from "@parcelis/schemas";
import { acceptTenantPortalInvitation, getTenantPortalInvitationDetails } from "../tenants/portal-invitations";
import { publicProcedure, router, tenantProcedure } from "./trpc";

export const tenantPortalRouter = router({
  invitationDetails: publicProcedure
    .input(tenantPortalInvitationInputSchema)
    .mutation(({ ctx, input }) =>
      getTenantPortalInvitationDetails(ctx.prisma, input.token, ctx.tenantSession?.accountId),
    ),
  acceptInvitation: publicProcedure
    .input(acceptTenantPortalInvitationInputSchema)
    .mutation(({ ctx, input }) => acceptTenantPortalInvitation(ctx.prisma, input, ctx.tenantSession?.accountId)),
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
