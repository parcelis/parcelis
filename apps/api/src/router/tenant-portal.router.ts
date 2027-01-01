import { Prisma } from "@parcelis/db";
import { getCalendarDate } from "@parcelis/jobs";
import {
  acceptTenantPortalInvitationInputSchema,
  invoiceByIdInputSchema,
  imageUploadMaxSizeBytes,
  maintenanceTicketByIdInputSchema,
  summarizeInvoiceBalances,
  tenantPortalInvitationInputSchema,
  type ReceivableInvoice,
} from "@parcelis/schemas";
import { TRPCError } from "@trpc/server";
import { getInvoiceStatus } from "../invoices/invoice-status";
import { isOnLeaseRoster, leaseRosterPeriodSelect, markRentInvoiceIssued } from "../leases/lease-amendments";
import { recordMaintenanceStatusEvent } from "../modules/activity-events";
import {
  createMaintenanceImageDownloadUrl,
  createPropertyImageDownloadUrl,
  getObjectBuffer,
} from "../modules/object-storage.config";
import { acceptTenantPortalInvitation, getTenantPortalInvitationDetails } from "../tenants/portal-invitations";
import { publicProcedure, router, tenantProcedure } from "./trpc";

function portalTenantWhere(accountId: number) {
  return {
    portalAccountId: accountId,
    accountStatus: "activated" as const,
    archivedAt: null,
  } satisfies Prisma.TenantWhereInput;
}

function resolveInvoiceStatus(invoice: { dueOn: Date; balanceCents: number; status: string }, timeZone: string) {
  if (invoice.status === "void") return "void";
  return getInvoiceStatus(invoice.dueOn, invoice.balanceCents, timeZone);
}

function summarizeLeasePayments(invoices: (ReceivableInvoice & { currencyCode: string })[], today: string) {
  const byCurrency = new Map<string, ReceivableInvoice[]>();
  for (const invoice of invoices) {
    const group = byCurrency.get(invoice.currencyCode) ?? [];
    group.push(invoice);
    byCurrency.set(invoice.currencyCode, group);
  }

  return Array.from(byCurrency, ([currencyCode, group]) => {
    const { recordedPaymentCents, overdueCents, outstandingCents } = summarizeInvoiceBalances(group, today);
    return { currencyCode, paidCents: recordedPaymentCents, overdueCents, outstandingCents };
  });
}

async function portalMaintenanceWhere(
  prisma: Pick<Prisma.TransactionClient, "leaseTenant">,
  accountId: number,
): Promise<Prisma.MaintenanceTicketWhereInput | null> {
  const tenant = portalTenantWhere(accountId);
  const assignments = await prisma.leaseTenant.findMany({
    where: {
      tenant,
      lease: { archivedAt: null, status: { in: ["active", "notice"] }, propertyId: { not: null } },
    },
    select: {
      tenantId: true,
      ...leaseRosterPeriodSelect,
      lease: {
        select: {
          organizationId: true,
          propertyId: true,
          startsOn: true,
          endsOn: true,
          continueMonthToMonthAfterEnd: true,
          organization: { select: { timeZone: true } },
        },
      },
    },
  });

  const now = new Date();
  const locations = assignments.flatMap((assignment) => {
    const { organization, organizationId, propertyId, startsOn, endsOn, continueMonthToMonthAfterEnd } =
      assignment.lease;
    const today = new Date(`${getCalendarDate(now, organization.timeZone)}T00:00:00.000Z`);
    if (
      propertyId === null ||
      (startsOn && startsOn > today) ||
      (endsOn && endsOn < today && !continueMonthToMonthAfterEnd) ||
      !isOnLeaseRoster(assignment, today)
    ) {
      return [];
    }
    return [{ organizationId, propertyId, requestedByTenantId: assignment.tenantId }];
  });
  if (locations.length === 0) return null;

  return { archivedAt: null, requestedByTenant: tenant, OR: locations };
}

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
    const tenant = portalTenantWhere(ctx.tenantSession.accountId);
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
          id: true,
          leaseId: true,
          invoiceNumber: true,
          balanceCents: true,
          currencyCode: true,
          dueOn: true,
          organization: { select: { timeZone: true } },
          lease: { select: { id: true, startsOn: true, endsOn: true, termType: true } },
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
          property: {
            select: {
              name: true,
              line1: true,
              line2: true,
              city: true,
              region: true,
              postalCode: true,
              imageObjectKey: true,
              contactName: true,
              contactEmail: true,
              contactPhone: true,
            },
          },
          unit: { select: { name: true } },
          startsOn: true,
          endsOn: true,
          termType: true,
          status: true,
          monthlyRentCents: true,
          rentDueDay: true,
          currencyCode: true,
          organization: { select: { currencyCode: true, timeZone: true } },
          tenants: {
            where: { tenant: { archivedAt: null } },
            select: {
              ...leaseRosterPeriodSelect,
              tenant: { select: { firstName: true, lastName: true, portalAccountId: true } },
            },
            orderBy: { tenantId: "asc" },
          },
          invoices: {
            where: {
              status: { not: "void" },
              recipients: { some: { tenant } },
            },
            select: {
              amountCents: true,
              balanceCents: true,
              currencyCode: true,
              dueOn: true,
              status: true,
              isSecurityDeposit: true,
            },
          },
        },
        orderBy: [{ startsOn: "desc" }, { id: "desc" }],
      }),
    ]);
    const leaseOptions = new Map(
      leases.map(({ id, startsOn, endsOn, termType }) => [id, { id, startsOn, endsOn, termType }]),
    );
    const payableInvoices = invoices.map(({ organization, lease, ...invoice }) => {
      if (!leaseOptions.has(lease.id)) leaseOptions.set(lease.id, lease);
      return {
        ...invoice,
        status: getInvoiceStatus(invoice.dueOn, invoice.balanceCents, organization.timeZone),
      };
    });
    return {
      name: ctx.tenantSession.name,
      profiles,
      payableInvoiceCount: payableInvoices.length,
      payableInvoices,
      payableInvoiceLeaseOptions: [...leaseOptions.values()],
      leases: await Promise.all(
        leases.map(async ({ invoices, organization, property, tenants, ...lease }) => {
          const today = getCalendarDate(new Date(), organization.timeZone);
          const sharesCurrentLease = lease.status === "active" || lease.status === "notice";
          const rosterDate = new Date(`${today}T00:00:00.000Z`);
          const roster = sharesCurrentLease
            ? tenants.filter((assignment) => isOnLeaseRoster(assignment, rosterDate))
            : [];
          const accountId = ctx.tenantSession.accountId;
          const coTenants = roster.some(({ tenant }) => tenant.portalAccountId === accountId)
            ? roster.flatMap(({ tenant }) =>
                tenant.portalAccountId === accountId ? [] : [`${tenant.firstName} ${tenant.lastName}`],
              )
            : [];
          let propertyDetails = null;
          if (property) {
            const { imageObjectKey, ...details } = property;
            propertyDetails = {
              ...details,
              imageUrl: await createPropertyImageDownloadUrl(imageObjectKey).catch(() => null),
            };
          }

          const currencyCode = lease.currencyCode ?? organization.currencyCode;
          return {
            ...lease,
            property: propertyDetails,
            coTenants,
            currencyCode,
            paymentTotals: summarizeLeasePayments(invoices, today),
            depositCollectedCents: invoices
              .filter((invoice) => invoice.isSecurityDeposit && invoice.currencyCode === currencyCode)
              .reduce((total, invoice) => total + Math.max(0, invoice.amountCents - invoice.balanceCents), 0),
          };
        }),
      ),
    };
  }),
  maintenanceTickets: tenantProcedure.query(async ({ ctx }) => {
    const where = await portalMaintenanceWhere(ctx.prisma, ctx.tenantSession.accountId);
    if (!where) return [];

    return ctx.prisma.maintenanceTicket.findMany({
      where,
      select: {
        id: true,
        ticketNumber: true,
        title: true,
        status: true,
        openedOn: true,
        unitLabel: true,
        isUrgent: true,
        priority: true,
        units: { select: { unit: { select: { name: true } } } },
        category: { select: { label: true } },
        property: { select: { name: true } },
      },
      orderBy: [{ openedOn: "desc" }, { id: "desc" }],
    });
  }),
  maintenanceTicketById: tenantProcedure.input(maintenanceTicketByIdInputSchema).query(async ({ ctx, input }) => {
    const where = await portalMaintenanceWhere(ctx.prisma, ctx.tenantSession.accountId);
    if (!where) return null;

    const ticket = await ctx.prisma.maintenanceTicket.findFirst({
      where: { ...where, id: input.id },
      select: {
        ticketNumber: true,
        title: true,
        status: true,
        openedOn: true,
        unitLabel: true,
        priority: true,
        isUrgent: true,
        consentToEnter: true,
        description: true,
        property: { select: { name: true } },
        category: { select: { label: true } },
        requestedByTenant: { select: { firstName: true, lastName: true } },
        units: { select: { unit: { select: { name: true } } } },
        attachments: {
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          select: { id: true, fileName: true, objectKey: true },
        },
      },
    });
    if (!ticket) return null;

    const { attachments, ...details } = ticket;
    return {
      ...details,
      attachments: await Promise.all(
        attachments.map(async ({ objectKey, ...attachment }) => ({
          ...attachment,
          imageUrl: await createMaintenanceImageDownloadUrl(objectKey).catch(() => null),
        })),
      ),
    };
  }),
  cancelMaintenanceTicket: tenantProcedure.input(maintenanceTicketByIdInputSchema).mutation(async ({ ctx, input }) => {
    const { accountId, name } = ctx.tenantSession;

    try {
      return await ctx.prisma.$transaction(
        async (tx) => {
          const scope = await portalMaintenanceWhere(tx, accountId);
          if (!scope) throw new TRPCError({ code: "NOT_FOUND", message: "Maintenance request not found." });

          const where = { ...scope, id: input.id };
          const [ticket] = await tx.maintenanceTicket.updateManyAndReturn({
            where: { ...where, status: "new" },
            data: { status: "canceled" },
            select: { id: true, organizationId: true, propertyId: true, ticketNumber: true, title: true },
          });
          if (!ticket) {
            const visible = await tx.maintenanceTicket.findFirst({ where, select: { id: true } });
            if (!visible) throw new TRPCError({ code: "NOT_FOUND", message: "Maintenance request not found." });
            throw new TRPCError({ code: "CONFLICT", message: "Only new maintenance requests can be canceled." });
          }

          await recordMaintenanceStatusEvent(tx, ticket, "new", "canceled", { id: `tenant:${accountId}`, name });
          return { id: ticket.id };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
        throw new TRPCError({
          code: "CONFLICT",
          message: "The request changed. Review its current status and try again.",
        });
      }
      throw error;
    }
  }),
  invoices: tenantProcedure.query(async ({ ctx }) => {
    const tenant = portalTenantWhere(ctx.tenantSession.accountId);
    const invoices = await ctx.prisma.invoice.findMany({
      where: { recipients: { some: { tenant } } },
      select: {
        id: true,
        invoiceNumber: true,
        leaseId: true,
        currencyCode: true,
        dueOn: true,
        paidOn: true,
        periodStartsOn: true,
        periodEndsOn: true,
        amountCents: true,
        balanceCents: true,
        status: true,
        isSecurityDeposit: true,
        createdAt: true,
        organization: { select: { timeZone: true } },
        property: { select: { id: true, name: true } },
        lease: { select: { unitId: true, unit: { select: { name: true } } } },
      },
      orderBy: [{ dueOn: "desc" }, { invoiceNumber: "desc" }],
    });
    return invoices.map(({ organization, lease, ...invoice }) => ({
      ...invoice,
      status: resolveInvoiceStatus(invoice, organization.timeZone),
      timeZone: organization.timeZone,
      lease: { unitId: lease.unitId, unitLabel: lease.unit?.name ?? "Not set" },
    }));
  }),
  invoiceById: tenantProcedure.input(invoiceByIdInputSchema).query(async ({ ctx, input }) => {
    const tenant = portalTenantWhere(ctx.tenantSession.accountId);
    const invoice = await ctx.prisma.invoice.findFirst({
      where: { id: input.id, recipients: { some: { tenant } } },
      include: {
        organization: { select: { timeZone: true } },
        property: { select: { id: true, name: true } },
        lease: { select: { startsOn: true, endsOn: true, unit: { select: { name: true } } } },
        items: { orderBy: { id: "asc" } },
        tenant: { select: { id: true, firstName: true, lastName: true } },
        recipients: { include: { tenant: { select: { id: true, firstName: true, lastName: true } } } },
        payments: {
          orderBy: { paidOn: "desc" },
          include: { tenant: { select: { id: true, firstName: true, lastName: true } } },
        },
      },
    });
    if (!invoice) return null;
    const { organization, lease, ...rest } = invoice;
    return {
      ...rest,
      status: resolveInvoiceStatus(invoice, organization.timeZone),
      lease: {
        startsOn: lease.startsOn,
        endsOn: lease.endsOn,
        unitLabel: lease.unit?.name ?? "Not set",
      },
    };
  }),
  invoicePdf: tenantProcedure.input(invoiceByIdInputSchema).query(async ({ ctx, input }) => {
    const tenant = portalTenantWhere(ctx.tenantSession.accountId);
    const invoice = await ctx.prisma.invoice.findFirst({
      where: { id: input.id, recipients: { some: { tenant } } },
      include: {
        organization: {
          select: {
            avatarObjectKey: true,
            addressLine1: true,
            addressLine2: true,
            city: true,
            region: true,
            postalCode: true,
            phone: true,
            timeZone: true,
          },
        },
        property: {
          select: { name: true, line1: true, line2: true, city: true, region: true, postalCode: true },
        },
        tenant: { select: { firstName: true, lastName: true } },
        lease: { select: { unit: { select: { name: true } } } },
        items: { orderBy: { id: "asc" } },
        payments: {
          where: { reversedAt: null },
          orderBy: { paidOn: "desc" },
          include: { tenant: { select: { firstName: true, lastName: true } } },
        },
      },
    });
    if (!invoice) throw new TRPCError({ code: "NOT_FOUND", message: "Invoice not found." });

    const organizationLogo = await getObjectBuffer(invoice.organization.avatarObjectKey, imageUploadMaxSizeBytes);
    const organization = {
      addressLine1: invoice.organization.addressLine1,
      addressLine2: invoice.organization.addressLine2,
      city: invoice.organization.city,
      region: invoice.organization.region,
      postalCode: invoice.organization.postalCode,
      phone: invoice.organization.phone,
    };
    const fileName = `invoice-${String(invoice.invoiceNumber).padStart(7, "0")}.pdf`;
    const pdfInvoice = {
      ...invoice,
      lease: { unitLabel: invoice.lease.unit?.name ?? "Not set" },
    };
    const { renderInvoicePdf } = await import("../modules/invoice-pdf");
    const content = await renderInvoicePdf(pdfInvoice, organizationLogo, organization);
    await markRentInvoiceIssued(ctx.prisma, invoice);
    return { contentBase64: content.toString("base64"), fileName };
  }),
});
