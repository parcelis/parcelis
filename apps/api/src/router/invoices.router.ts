import { lockOrganizationPartialPaymentPolicy, markInvoiceReceiptReconciliation } from "../leases/partial-payments";
import {
  createManualInvoiceInputSchema,
  createInvoiceChargeInputSchema,
  updateInvoiceChargeInputSchema,
  deleteInvoiceChargeInputSchema,
  deleteInvoiceInputSchema,
  hasInvoicePaymentHistory,
  reverseInvoicePaymentInputSchema,
  invoiceByIdInputSchema,
  invoiceListInputSchema,
  recordInvoicePaymentInputSchema,
  recordInvoicePaymentsInputSchema,
  updateInvoiceInputSchema,
  imageUploadMaxSizeBytes,
  formatInvoiceNumber,
} from "@parcelis/schemas";
import { ActivitySubjectType, LeaseStatus, Prisma } from "@parcelis/db";
import { getCalendarDate } from "@parcelis/jobs";
import { leaseRosterWhere, markRentInvoiceIssued } from "../leases/lease-amendments";
import { TRPCError } from "@trpc/server";
import { getObjectBuffer } from "../modules/object-storage.config";
import { getRolePermissions, requirePermission } from "../modules/permissions";
import { organizationProcedure, organizationProcedure as publicProcedure, router } from "./trpc";
import { getInvoiceStatus, synchronizeOverdueInvoices } from "../invoices/invoice-status";
import { recordInvoiceActivity } from "../modules/activity-events";
import { permissionProcedure } from "./procedures";

export const invoicesRouter = router({
  charges: organizationProcedure.query(async ({ ctx }) => {
    const permissions = await getRolePermissions(ctx.prisma, ctx.user.role);
    if (!permissions.invoices.view && !permissions.invoices.create) {
      throw new TRPCError({ code: "FORBIDDEN", message: "Permission denied: you cannot access invoice charges." });
    }
    const organizationId = ctx.organization.organizationId;
    const charges = await ctx.prisma.invoiceCharge.findMany({
      where: { organizationId },
      orderBy: [{ isDefault: "desc" }, { name: "asc" }],
    });
    if (charges.some((charge) => charge.isDefault)) return charges;
    await ctx.prisma.invoiceCharge.createMany({
      data: [{ organizationId, name: "Rent", description: "Monthly rent for {month} {year}", isDefault: true }],
      skipDuplicates: true,
    });
    return ctx.prisma.invoiceCharge.findMany({
      where: { organizationId },
      orderBy: [{ isDefault: "desc" }, { name: "asc" }],
    });
  }),
  createCharge: permissionProcedure("invoices", "create")
    .input(createInvoiceChargeInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.prisma.invoiceCharge.create({
        data: { ...input, description: input.description ?? null, organizationId: ctx.organization.organizationId },
      }),
    ),
  updateCharge: permissionProcedure("invoices", "edit")
    .input(updateInvoiceChargeInputSchema)
    .mutation(async ({ ctx, input }) => {
      await ctx.prisma.invoiceCharge.findFirstOrThrow({
        where: { id: input.id, organizationId: ctx.organization.organizationId },
      });
      return ctx.prisma.invoiceCharge.update({
        where: { id: input.id },
        data: { name: input.name, description: input.description },
      });
    }),
  deleteCharge: permissionProcedure("invoices", "delete")
    .input(deleteInvoiceChargeInputSchema)
    .mutation(async ({ ctx, input }) => {
      const charge = await ctx.prisma.invoiceCharge.findFirstOrThrow({
        where: { id: input.id, organizationId: ctx.organization.organizationId },
      });
      if (charge.isDefault)
        throw new TRPCError({ code: "BAD_REQUEST", message: "The default rent charge cannot be deleted." });
      await ctx.prisma.lease.updateMany({
        where: { organizationId: ctx.organization.organizationId, rentChargeId: input.id },
        data: { rentChargeId: null },
      });
      return ctx.prisma.invoiceCharge.delete({ where: { id: input.id }, select: { id: true } });
    }),
  list: publicProcedure.input(invoiceListInputSchema).query(async ({ ctx, input }) => {
    const permissions = await getRolePermissions(ctx.prisma, ctx.user.role);
    if (!permissions.invoices.view) {
      throw new TRPCError({ code: "FORBIDDEN", message: "Permission denied: you cannot view invoices." });
    }
    await synchronizeOverdueInvoices(
      ctx.prisma,
      ctx.organization.organizationId,
      getCalendarDate(new Date(), ctx.organization.organization.timeZone),
    );
    const query = {
      where: {
        organizationId: ctx.organization.organizationId,
        ...(input.tenantId ? { recipients: { some: { tenantId: input.tenantId } } } : {}),
      },
      include: {
        lease: { select: { unit: { select: { name: true } } } },
        property: { select: { id: true, name: true } },
        recipients: { include: { tenant: { select: { id: true, firstName: true, lastName: true } } } },
      },
      orderBy: { dueOn: "desc" },
    } satisfies Prisma.InvoiceFindManyArgs;
    const invoices = permissions.tenants.view
      ? await ctx.prisma.invoice.findMany(query)
      : await ctx.prisma.invoice
          .findMany({ ...query, include: { ...query.include, recipients: false } })
          .then((invoices) => invoices.map((invoice) => ({ ...invoice, recipients: [] })));

    return invoices.map(({ lease, ...invoice }) => ({
      ...invoice,
      lease: { unitLabel: lease.unit?.name ?? "Not set" },
    }));
  }),
  byId: publicProcedure.input(invoiceByIdInputSchema).query(async ({ ctx, input }) => {
    const permissions = await getRolePermissions(ctx.prisma, ctx.user.role);
    if (!permissions.invoices.view) {
      throw new TRPCError({ code: "FORBIDDEN", message: "Permission denied: you cannot view invoices." });
    }
    await synchronizeOverdueInvoices(
      ctx.prisma,
      ctx.organization.organizationId,
      getCalendarDate(new Date(), ctx.organization.organization.timeZone),
    );
    const query = {
      where: { id: input.id, organizationId: ctx.organization.organizationId },
      include: {
        property: { select: { id: true, name: true } },
        lease: { select: { startsOn: true, endsOn: true, unit: { select: { name: true } } } },
        items: { orderBy: { id: "asc" } },
      },
    } satisfies Prisma.InvoiceFindFirstArgs;
    if (permissions.tenants.view) {
      const invoice = await ctx.prisma.invoice.findFirst({
        ...query,
        include: {
          ...query.include,
          tenant: { select: { id: true, firstName: true, lastName: true } },
          recipients: { include: { tenant: { select: { id: true, firstName: true, lastName: true } } } },
          payments: {
            orderBy: { paidOn: "desc" },
            include: { tenant: { select: { id: true, firstName: true, lastName: true } } },
          },
        },
      });
      if (!invoice) return null;
      return {
        ...invoice,
        lease: {
          startsOn: invoice.lease.startsOn,
          endsOn: invoice.lease.endsOn,
          unitLabel: invoice.lease.unit?.name ?? "Not set",
        },
      };
    }

    const invoice = await ctx.prisma.invoice.findFirst({
      ...query,
      include: {
        ...query.include,
        payments: { orderBy: { paidOn: "desc" } },
      },
    });
    if (!invoice) return null;
    return {
      ...invoice,
      tenant: null,
      recipients: [],
      payments: invoice.payments.map((payment) => ({ ...payment, tenant: null })),
      lease: {
        startsOn: invoice.lease.startsOn,
        endsOn: invoice.lease.endsOn,
        unitLabel: invoice.lease.unit?.name ?? "Not set",
      },
    };
  }),
  pdf: publicProcedure.input(invoiceByIdInputSchema).query(async ({ ctx, input }) => {
    const permissions = await getRolePermissions(ctx.prisma, ctx.user.role);
    if (!permissions.invoices.view) {
      throw new TRPCError({ code: "FORBIDDEN", message: "Permission denied: you cannot view invoices." });
    }
    await synchronizeOverdueInvoices(
      ctx.prisma,
      ctx.organization.organizationId,
      getCalendarDate(new Date(), ctx.organization.organization.timeZone),
    );
    const invoice = await ctx.prisma.invoice.findFirst({
      where: { id: input.id, organizationId: ctx.organization.organizationId },
      include: {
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

    const organizationLogo = await getObjectBuffer(
      ctx.organization.organization.avatarObjectKey,
      imageUploadMaxSizeBytes,
    );
    const organization = {
      addressLine1: ctx.organization.organization.addressLine1,
      addressLine2: ctx.organization.organization.addressLine2,
      city: ctx.organization.organization.city,
      region: ctx.organization.organization.region,
      postalCode: ctx.organization.organization.postalCode,
      phone: ctx.organization.organization.phone,
    };
    const fileName = `invoice-${String(invoice.invoiceNumber).padStart(7, "0")}.pdf`;
    const redactedTenant = { firstName: "Restricted", lastName: "" };
    const pdfInvoice = {
      ...invoice,
      tenant: permissions.tenants.view ? invoice.tenant : redactedTenant,
      payments: permissions.tenants.view
        ? invoice.payments
        : invoice.payments.map((payment) => ({ ...payment, tenant: redactedTenant })),
      lease: { unitLabel: invoice.lease.unit?.name ?? "Not set" },
    };
    const { renderInvoicePdf } = await import("../modules/invoice-pdf");
    const content = await renderInvoicePdf(pdfInvoice, organizationLogo, organization);
    await markRentInvoiceIssued(ctx.prisma, invoice);
    return { contentBase64: content.toString("base64"), fileName };
  }),
  createManual: publicProcedure.input(createManualInvoiceInputSchema).mutation(async ({ ctx, input }) => {
    await requirePermission(ctx.prisma, ctx.user.role, "invoices", "create");
    const organizationId = ctx.organization.organizationId;
    const rosterDate = getCalendarDate(new Date(), ctx.organization.organization.timeZone);
    const lease = await ctx.prisma.lease.findFirst({
      where: { id: input.leaseId, organizationId: ctx.organization.organizationId },
      select: {
        id: true,
        propertyId: true,
        status: true,
        revision: true,
        amendmentEffectiveOn: true,
        billingResponsibility: true,
        tenants: {
          where: leaseRosterWhere(rosterDate),
          orderBy: [{ createdAt: "asc" }, { tenantId: "asc" }],
          select: { tenantId: true },
        },
      },
    });
    if (!lease || lease.propertyId === null || lease.propertyId !== input.propertyId) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Select a lease for the chosen property." });
    }
    if (lease.status === LeaseStatus.draft) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Draft leases cannot receive invoices." });
    }

    const tenantId = input.tenantId ?? lease.tenants[0]?.tenantId;
    if (tenantId === undefined || !lease.tenants.some((tenant) => tenant.tenantId === tenantId)) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "The selected tenant is not on this lease." });
    }
    let billingResponsibility = lease.billingResponsibility;
    if (lease.amendmentEffectiveOn && lease.amendmentEffectiveOn.toISOString().slice(0, 10) > rosterDate) {
      const amendment = await ctx.prisma.activityEvent.findFirst({
        where: {
          organizationId,
          subjectId: lease.id,
          subjectType: ActivitySubjectType.lease,
          action: "lease.amended",
        },
        orderBy: { id: "desc" },
        select: { metadata: true },
      });
      const metadata = amendment?.metadata;
      if (
        metadata &&
        typeof metadata === "object" &&
        "before" in metadata &&
        metadata.before &&
        typeof metadata.before === "object" &&
        "billingResponsibility" in metadata.before &&
        (metadata.before.billingResponsibility === "joint" || metadata.before.billingResponsibility === "individual")
      ) {
        billingResponsibility = metadata.before.billingResponsibility;
      }
    }
    const recipientTenantIds =
      billingResponsibility === "joint" ? lease.tenants.map(({ tenantId }) => tenantId) : [tenantId];

    const amountCents = input.items.reduce((total, item) => total + item.quantity * item.rateCents, 0);
    if (amountCents <= 0) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "An invoice must have a positive total." });
    }
    if (input.paidCents > amountCents) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Already paid cannot exceed the invoice total." });
    }
    const dueOn = new Date(input.dueOn);
    dueOn.setUTCHours(0, 0, 0, 0);

    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await ctx.prisma.$transaction(
          async (tx) => {
            const currentLease = await tx.lease.findFirst({
              where: { id: lease.id, organizationId, revision: lease.revision },
              select: { allowPartialPayments: true },
            });
            if (!currentLease) {
              throw new TRPCError({
                code: "CONFLICT",
                message: "The lease changed while creating the invoice. Reload it and try again.",
              });
            }
            if (
              !input.reconcileReceipt &&
              input.paidCents > 0 &&
              input.paidCents < amountCents &&
              (!currentLease.allowPartialPayments || !(await lockOrganizationPartialPaymentPolicy(tx, organizationId)))
            ) {
              throw new TRPCError({
                code: "BAD_REQUEST",
                message: "This lease requires the invoice to be paid in full.",
              });
            }
            const existingInvoice = await tx.invoice.findFirst({
              where: {
                leaseId: lease.id,
                ...(billingResponsibility === "joint" ? {} : { tenantId }),
                periodStartsOn: dueOn,
                isSecurityDeposit: false,
              },
              select: { invoiceNumber: true },
            });
            if (existingInvoice) {
              throw new TRPCError({
                code: "CONFLICT",
                message: `An invoice already exists for this lease and billing date (${formatInvoiceNumber(existingInvoice.invoiceNumber)}).`,
              });
            }
            // Create the invoice with its items and recipients
            const invoice = await tx.invoice.create({
              data: {
                organizationId: ctx.organization.organizationId,
                leaseId: lease.id,
                propertyId: input.propertyId,
                tenantId,
                recipients: {
                  create: recipientTenantIds.map((tenantId) => ({
                    tenantId,
                  })),
                },
                periodStartsOn: dueOn,
                periodEndsOn: dueOn,
                dueOn,
                amountCents,
                balanceCents: amountCents - input.paidCents,
                status: getInvoiceStatus(dueOn, amountCents - input.paidCents, ctx.organization.organization.timeZone),
                paidOn: input.paidCents === amountCents ? dueOn : null,
                paidByTenantId: input.paidCents === amountCents ? tenantId : null,
                paymentMethod: input.paidCents === amountCents ? "other" : null,
                items: {
                  create: input.items.map((item) => ({
                    ...item,
                    description: item.description || null,
                    amountCents: item.quantity * item.rateCents,
                  })),
                },
              },
              include: { items: true },
            });
            await recordInvoiceActivity(tx, invoice, "invoice.created");
            if (input.paidCents > 0) {
              await tx.invoicePayment.create({
                data: {
                  organizationId: ctx.organization.organizationId,
                  invoiceId: invoice.id,
                  tenantId,
                  amountCents: input.paidCents,
                  paidOn: dueOn,
                  paymentMethod: "other",
                },
              });
              if (input.reconcileReceipt) {
                await markInvoiceReceiptReconciliation(tx, organizationId, invoice.id);
                await recordInvoiceActivity(
                  tx,
                  invoice,
                  "invoice.payment_recorded",
                  {
                    amountCents: input.paidCents,
                    paymentMethod: "other",
                    paidOn: dueOn.toISOString(),
                    tenantId,
                    reconcileReceipt: true,
                  },
                  ctx.user,
                );
              }
            }
            return invoice;
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034" && attempt < 2) {
          continue;
        }
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          (error.code === "P2002" || error.code === "P2034")
        ) {
          throw new TRPCError({
            code: "CONFLICT",
            message: "An invoice already exists for this lease and billing date.",
          });
        }
        throw error;
      }
    }
    throw new TRPCError({ code: "CONFLICT", message: "An invoice already exists for this lease and billing date." });
  }),
  recordPayment: publicProcedure.input(recordInvoicePaymentInputSchema).mutation(async ({ ctx, input }) => {
    await requirePermission(ctx.prisma, ctx.user.role, "invoices", "edit");
    try {
      return await ctx.prisma.$transaction(
        async (tx) => {
          const invoice = await tx.invoice.findFirstOrThrow({
            where: { id: input.id, organizationId: ctx.organization.organizationId },
            select: {
              id: true,
              invoiceNumber: true,
              propertyId: true,
              dueOn: true,
              balanceCents: true,
              recipients: {
                select: { tenantId: true },
              },
              lease: {
                select: { allowPartialPayments: true },
              },
            },
          });
          const responsibleTenantIds = new Set(invoice.recipients.map(({ tenantId }) => tenantId));

          if (!responsibleTenantIds.has(input.paidByTenantId)) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "Select a tenant responsible for this invoice.",
            });
          }
          if (input.amountCents > invoice.balanceCents) {
            throw new TRPCError({ code: "BAD_REQUEST", message: "Payment cannot exceed the remaining balance." });
          }
          if (
            !input.reconcileReceipt &&
            input.amountCents < invoice.balanceCents &&
            (!invoice.lease.allowPartialPayments ||
              !(await lockOrganizationPartialPaymentPolicy(tx, ctx.organization.organizationId)))
          ) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "This lease requires the invoice to be paid in full.",
            });
          }
          const balanceCents = invoice.balanceCents - input.amountCents;
          const payment = await tx.invoicePayment.create({
            data: {
              organizationId: ctx.organization.organizationId,
              invoiceId: input.id,
              tenantId: input.paidByTenantId,
              amountCents: input.amountCents,
              paymentMethod: input.paymentMethod,
              paidOn: input.paidOn,
            },
          });
          const updatedInvoice = await tx.invoice.update({
            where: { id: input.id },
            data: {
              balanceCents,
              paidOn: balanceCents === 0 ? input.paidOn : null,
              paidByTenantId: balanceCents === 0 ? input.paidByTenantId : null,
              paymentMethod: balanceCents === 0 ? input.paymentMethod : null,
              status: getInvoiceStatus(invoice.dueOn, balanceCents, ctx.organization.organization.timeZone),
            },
          });
          if (input.reconcileReceipt) {
            await markInvoiceReceiptReconciliation(tx, ctx.organization.organizationId, invoice.id);
          }
          await recordInvoiceActivity(
            tx,
            updatedInvoice,
            "invoice.payment_recorded",
            {
              amountCents: input.amountCents,
              paymentMethod: input.paymentMethod,
              paidOn: input.paidOn.toISOString(),
              tenantId: input.paidByTenantId,
              ...(input.reconcileReceipt ? { reconcileReceipt: true } : {}),
            },
            ctx.user,
          );
          return payment;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
        throw new TRPCError({
          code: "CONFLICT",
          message: "This invoice changed while recording the payment. Please try again.",
        });
      }
      throw error;
    }
  }),
  recordPayments: publicProcedure.input(recordInvoicePaymentsInputSchema).mutation(async ({ ctx, input }) => {
    await requirePermission(ctx.prisma, ctx.user.role, "invoices", "edit");
    try {
      return await ctx.prisma.$transaction(
        async (tx) => {
          const invoice = await tx.invoice.findFirstOrThrow({
            where: { id: input.id, organizationId: ctx.organization.organizationId },
            select: {
              dueOn: true,
              balanceCents: true,
              recipients: {
                select: { tenantId: true },
              },
              lease: {
                select: { allowPartialPayments: true },
              },
            },
          });
          const responsibleTenantIds = new Set(invoice.recipients.map(({ tenantId }) => tenantId));

          if (input.payments.some(({ paidByTenantId }) => !responsibleTenantIds.has(paidByTenantId))) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "Select a tenant responsible for this invoice.",
            });
          }
          const paymentTotalCents = input.payments.reduce((total, payment) => total + payment.amountCents, 0);
          if (paymentTotalCents > invoice.balanceCents) {
            throw new TRPCError({ code: "BAD_REQUEST", message: "Payments cannot exceed the remaining balance." });
          }
          if (
            !input.reconcileReceipt &&
            paymentTotalCents < invoice.balanceCents &&
            (!invoice.lease.allowPartialPayments ||
              !(await lockOrganizationPartialPaymentPolicy(tx, ctx.organization.organizationId)))
          ) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "This lease requires the invoice to be paid in full.",
            });
          }
          const balanceCents = invoice.balanceCents - paymentTotalCents;
          const latestPayment = input.payments.reduce((latest, payment) =>
            payment.paidOn >= latest.paidOn ? payment : latest,
          );
          const payments = [];
          for (const payment of input.payments) {
            payments.push(
              await tx.invoicePayment.create({
                data: {
                  organizationId: ctx.organization.organizationId,
                  invoiceId: input.id,
                  tenantId: payment.paidByTenantId,
                  amountCents: payment.amountCents,
                  paymentMethod: payment.paymentMethod,
                  paidOn: payment.paidOn,
                },
              }),
            );
          }
          const updatedInvoice = await tx.invoice.update({
            where: { id: input.id },
            data: {
              balanceCents,
              paidOn: balanceCents === 0 ? latestPayment.paidOn : null,
              paidByTenantId: balanceCents === 0 ? latestPayment.paidByTenantId : null,
              paymentMethod: balanceCents === 0 ? latestPayment.paymentMethod : null,
              status: getInvoiceStatus(invoice.dueOn, balanceCents, ctx.organization.organization.timeZone),
            },
          });
          if (input.reconcileReceipt) {
            await markInvoiceReceiptReconciliation(tx, ctx.organization.organizationId, input.id);
          }
          for (const payment of input.payments) {
            await recordInvoiceActivity(
              tx,
              updatedInvoice,
              "invoice.payment_recorded",
              {
                amountCents: payment.amountCents,
                paymentMethod: payment.paymentMethod,
                paidOn: payment.paidOn.toISOString(),
                tenantId: payment.paidByTenantId,
                ...(input.reconcileReceipt ? { reconcileReceipt: true } : {}),
              },
              ctx.user,
            );
          }
          return payments;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
        throw new TRPCError({
          code: "CONFLICT",
          message: "This invoice changed while recording payments. Please try again.",
        });
      }
      throw error;
    }
  }),
  update: publicProcedure.input(updateInvoiceInputSchema).mutation(async ({ ctx, input }) => {
    await requirePermission(ctx.prisma, ctx.user.role, "invoices", "edit");
    const amountCents = input.items.reduce((total, item) => total + item.quantity * item.rateCents, 0);
    if (amountCents <= 0) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "An invoice must have a positive total." });
    }
    try {
      const dueOn = new Date(input.dueOn);
      dueOn.setUTCHours(0, 0, 0, 0);
      return await ctx.prisma.$transaction(
        async (tx) => {
          const invoice = await tx.invoice.findFirstOrThrow({
            where: { id: input.id, organizationId: ctx.organization.organizationId },
            select: { amountCents: true, balanceCents: true, status: true },
          });
          if (invoice.status === "void") {
            throw new TRPCError({ code: "BAD_REQUEST", message: "Void invoices cannot be edited." });
          }
          const paidCents = invoice.amountCents - invoice.balanceCents;
          if (paidCents > amountCents) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "Invoice total cannot be lower than payments received.",
            });
          }
          const latestPayment =
            amountCents === paidCents && invoice.balanceCents > 0
              ? await tx.invoicePayment.findFirst({
                  where: { invoiceId: input.id, organizationId: ctx.organization.organizationId, reversedAt: null },
                  orderBy: [{ paidOn: "desc" }, { id: "desc" }],
                  select: { paidOn: true, tenantId: true, paymentMethod: true },
                })
              : null;
          const updatedInvoice = await tx.invoice.update({
            where: { id: input.id },
            data: {
              dueOn,
              amountCents,
              balanceCents: amountCents - paidCents,
              status: getInvoiceStatus(dueOn, amountCents - paidCents, ctx.organization.organization.timeZone),
              ...(amountCents > paidCents
                ? { paidOn: null, paidByTenantId: null, paymentMethod: null }
                : latestPayment
                  ? {
                      paidOn: latestPayment.paidOn,
                      paidByTenantId: latestPayment.tenantId,
                      paymentMethod: latestPayment.paymentMethod,
                    }
                  : {}),
              items: {
                deleteMany: {},
                create: input.items.map((item) => ({
                  ...item,
                  description: item.description || null,
                  amountCents: item.quantity * item.rateCents,
                })),
              },
            },
            include: { items: { orderBy: { id: "asc" } } },
          });
          await recordInvoiceActivity(tx, updatedInvoice, "invoice.updated");
          return updatedInvoice;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
        throw new TRPCError({ code: "CONFLICT", message: "This invoice changed while saving. Please try again." });
      }
      throw error;
    }
  }),
  delete: publicProcedure.input(deleteInvoiceInputSchema).mutation(async ({ ctx, input }) => {
    await requirePermission(ctx.prisma, ctx.user.role, "invoices", "delete");
    try {
      return await ctx.prisma.$transaction(
        async (tx) => {
          const invoice = await tx.invoice.findFirstOrThrow({
            where: { id: input.id, organizationId: ctx.organization.organizationId },
            select: {
              id: true,
              amountCents: true,
              balanceCents: true,
              paidOn: true,
              paidByTenantId: true,
              paymentMethod: true,
              status: true,
              _count: { select: { payments: true } },
            },
          });
          if (hasInvoicePaymentHistory(invoice, invoice._count.payments)) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "Invoices with payment history cannot be deleted.",
            });
          }
          return tx.invoice.delete({ where: { id: invoice.id }, select: { id: true } });
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
        throw new TRPCError({ code: "CONFLICT", message: "This invoice changed while deleting. Please try again." });
      }
      throw error;
    }
  }),
  reversePayment: publicProcedure.input(reverseInvoicePaymentInputSchema).mutation(async ({ ctx, input }) => {
    await requirePermission(ctx.prisma, ctx.user.role, "invoices", "delete");
    try {
      return await ctx.prisma.$transaction(
        async (tx) => {
          const payment = await tx.invoicePayment.findFirstOrThrow({
            where: { id: input.id, organizationId: ctx.organization.organizationId },
            select: { invoiceId: true, amountCents: true, reversedAt: true },
          });
          if (payment.reversedAt) return { id: input.id };
          const invoice = await tx.invoice.findFirstOrThrow({
            where: { id: payment.invoiceId, organizationId: ctx.organization.organizationId },
            select: { amountCents: true, balanceCents: true, dueOn: true, status: true },
          });
          if (invoice.status === "void" || invoice.balanceCents + payment.amountCents > invoice.amountCents) {
            throw new TRPCError({
              code: "CONFLICT",
              message:
                "This payment cannot be reversed because the invoice balance is inconsistent or the invoice is void.",
            });
          }
          const reversedAt = new Date();
          await tx.invoicePayment.update({
            where: { id: input.id },
            data: {
              reversedAt,
              reversedById: String(ctx.user.id),
              reversedByName: ctx.user.name,
              reversalReason: input.reason,
            },
          });
          const balanceCents = invoice.balanceCents + payment.amountCents;
          const updatedInvoice = await tx.invoice.update({
            where: { id: payment.invoiceId },
            data: {
              balanceCents,
              status: getInvoiceStatus(invoice.dueOn, balanceCents, ctx.organization.organization.timeZone),
              paidOn: null,
              paidByTenantId: null,
              paymentMethod: null,
            },
          });
          await tx.note.create({
            data: {
              invoiceId: payment.invoiceId,
              body: `Payment of $${(payment.amountCents / 100).toFixed(2)} reversed by ${ctx.user.name}.\nReason: ${input.reason}`,
            },
          });
          await recordInvoiceActivity(
            tx,
            updatedInvoice,
            "invoice.payment_reversed",
            {
              paymentId: input.id,
              amountCents: payment.amountCents,
              reason: input.reason,
            },
            ctx.user,
          );
          return { id: input.id };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
        throw new TRPCError({
          code: "CONFLICT",
          message: "This invoice changed while reversing the payment. Please try again.",
        });
      }
      throw error;
    }
  }),
});
