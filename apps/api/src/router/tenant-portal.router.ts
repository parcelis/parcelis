import type { Prisma } from "@parcelis/db";
import { acceptTenantPortalInvitationInputSchema, tenantPortalInvitationInputSchema } from "@parcelis/schemas";
import { getInvoiceStatus } from "../invoices/invoice-status";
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
    const tenant: Prisma.TenantWhereInput = {
      portalAccountId: ctx.tenantSession.accountId,
      accountStatus: "activated",
      archivedAt: null,
    };
    const [profiles, invoices, leases] = await Promise.all([
      ctx.prisma.tenant.findMany({
        where: tenant,
        select: {
          id: true,
          firstName: true,
          lastName: true,
          organization: { select: { name: true, timeZone: true } },
        },
        orderBy: [{ organization: { name: "asc" } }, { id: "asc" }],
      }),
      ctx.prisma.invoice.findMany({
        where: {
          recipients: { some: { tenant } },
          status: { in: ["open", "overdue"] },
          balanceCents: { gt: 0 },
        },
        select: {
          invoiceNumber: true,
          balanceCents: true,
          currencyCode: true,
          dueOn: true,
          organization: { select: { timeZone: true } },
        },
        orderBy: [{ dueOn: "asc" }, { invoiceNumber: "asc" }],
      }),
      ctx.prisma.lease.findMany({
        where: {
          tenants: { some: { tenant } },
          archivedAt: null,
          status: { not: "draft" },
        },
        select: {
          id: true,
          startsOn: true,
          endsOn: true,
          termType: true,
        },
        orderBy: [{ startsOn: "desc" }, { id: "desc" }],
      }),
    ]);
    const payableInvoices = invoices.map(({ organization, ...invoice }) => ({
      ...invoice,
      status: getInvoiceStatus(invoice.dueOn, invoice.balanceCents, organization.timeZone),
    }));
    return {
      name: ctx.tenantSession.name,
      profiles,
      payableInvoiceCount: payableInvoices.length,
      payableInvoices,
      leases,
    };
  }),
});
