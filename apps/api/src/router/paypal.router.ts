import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@parcelis/db";
import {
  encryptPayPalSecret,
  getOrganizationPayPalSettings,
  payPalCheckIntervalMs,
  PayPalCheckoutError,
  PayPalConfigurationError,
  payPalProcessingStatuses,
  payPalReviewAgeMs,
  recoverOrder,
  resolvePayPalCredentials,
  resolvePayPalSettings,
} from "@parcelis/db/paypal";
import {
  formatInvoiceNumber,
  payPalCaptureInput,
  payPalCheckoutInput,
  payPalConnectionReturnInput,
  payPalCreateOrderInput,
  payPalGatewayInput,
  payPalGatewaySettingsInput,
  payPalInvoiceInput,
  payPalLinkInput,
} from "@parcelis/schemas";
import { TRPCError } from "@trpc/server";
import { requireOrganizationAdministrator } from "../modules/authorization";
import { requirePermission } from "../modules/permissions";
import {
  createPayPalOrder,
  createReferral,
  getClientToken,
  getMerchantStatus,
  getOrganizationPayPalConfig,
  payPalAmount,
  type PayPalConfig,
  PayPalRequestError,
  requirePayPalConfig,
} from "../paypal/client";
import { organizationProcedure, publicProcedure, router } from "./trpc";

const organizationAdmin = organizationProcedure.use(({ ctx, next }) => {
  requireOrganizationAdministrator(ctx.organization.role);
  return next({ ctx });
});
const invoiceEditor = organizationProcedure.use(async ({ ctx, next }) => {
  await requirePermission(ctx.prisma, ctx.user.role, "invoices", "edit");
  return next({ ctx });
});

const linkLifetime = 7 * 24 * 60 * 60 * 1000;

function checkoutError(error: unknown): never {
  if (error instanceof PayPalCheckoutError) throw new TRPCError({ code: error.code, message: error.message });
  throw error;
}

function tokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function getEnabledPaymentMethods(config: PayPalConfig, merchantCardsEnabled: boolean, currencyCode: string) {
  const methods = {
    cardsEnabled: config.cards && merchantCardsEnabled,
    payPalEnabled: config.payPalEnabled,
    venmoEnabled: config.venmoEnabled && currencyCode === "USD",
    creditEnabled: config.creditEnabled,
  };
  return Object.values(methods).some(Boolean) ? methods : null;
}

async function getLink(prisma: PrismaClient, token: string) {
  const link = await prisma.invoicePaymentLink.findFirst({
    where: { id: tokenHash(token), expiresAt: { gt: new Date() } },
    include: {
      recipient: {
        include: {
          invoice: {
            include: {
              organization: { select: { name: true, payPalMerchant: true } },
              lease: { select: { allowPartialPayments: true } },
              paymentReservation: { select: { orderId: true } },
            },
          },
        },
      },
      attempts: {
        where: { status: { not: "created" } },
        select: { id: true, status: true, amountCents: true, captureId: true, gatewayEnvironment: true },
        orderBy: { createdAt: "desc" },
        take: 1,
      },
    },
  });
  if (!link) throw new TRPCError({ code: "NOT_FOUND", message: "This payment link is invalid or expired." });
  return link;
}

export const paypalRouter = router({
  paymentActivity: organizationProcedure.input(payPalInvoiceInput).query(async ({ ctx, input }) => {
    await requirePermission(ctx.prisma, ctx.user.role, "invoices", "view");
    const invoice = await ctx.prisma.invoice.findFirst({
      where: { id: input.invoiceId, organizationId: ctx.organization.organizationId },
      select: {
        organization: { select: { payPalMerchant: { select: { ready: true, environment: true } } } },
        payments: { where: { paymentAttempt: { isNot: null } }, select: { id: true, amountCents: true, reversedAt: true } },
        paymentReservation: {
          select: {
            attempt: {
              select: {
                status: true,
                amountCents: true,
                currencyCode: true,
                createdAt: true,
                link: {
                  select: { recipient: { select: { tenant: { select: { firstName: true, lastName: true } } } } },
                },
              },
            },
          },
        },
      },
    });
    const merchant = invoice?.organization.payPalMerchant;
    const order = invoice?.paymentReservation?.attempt;
    return {
      enabled: Boolean(
        merchant?.ready &&
        merchant.environment ===
          (await getOrganizationPayPalConfig(ctx.prisma, ctx.organization.organizationId))?.environment,
      ),
      managedPayments: invoice?.payments ?? [],
      pending:
        order && payPalProcessingStatuses.includes(order.status)
          ? {
              amountCents: order.amountCents,
              currencyCode: order.currencyCode,
              tenant: order.link.recipient.tenant,
              needsReview: Date.now() - order.createdAt.getTime() >= payPalReviewAgeMs,
            }
          : null,
    };
  }),
  gatewaySettings: organizationAdmin.query(async ({ ctx }) => {
    const organizationId = ctx.organization.organizationId;
    const [saved, merchant] = await Promise.all([
      getOrganizationPayPalSettings(ctx.prisma, organizationId),
      ctx.prisma.payPalMerchant.findUnique({
        where: { organizationId },
        select: { ready: true, cardsEnabled: true, environment: true, archivedAt: true },
      }),
    ]);
    const config = resolvePayPalSettings(saved);
    const origin = URL.parse(process.env.NEXTAUTH_URL ?? "")?.origin;
    let hasClientSecret = false;
    let clientSecretError: string | null = null;
    try {
      hasClientSecret = Boolean(resolvePayPalCredentials(saved));
    } catch (error) {
      if (!(error instanceof PayPalConfigurationError)) throw error;
      clientSecretError = error.message;
    }
    return {
      friendlyName: saved?.friendlyName ?? "",
      environment: saved?.environment ?? (config.environment === "live" ? "live" : "sandbox"),
      clientId: saved?.clientId ?? "",
      partnerMerchantId: saved?.partnerMerchantId ?? "",
      partnerAttributionId: saved?.partnerAttributionId ?? "",
      webhookId: saved?.webhookId ?? "",
      cardsEnabled: saved?.cardsEnabled ?? false,
      cardProcessingApproved:
        merchant?.ready && !merchant.archivedAt && merchant.environment === config.environment
          ? merchant.cardsEnabled
          : null,
      payPalEnabled: saved?.payPalEnabled ?? true,
      venmoEnabled: saved?.venmoEnabled ?? true,
      creditEnabled: saved?.creditEnabled ?? true,
      tokenizeEnabled: false,
      hasClientSecret,
      clientSecretError,
      webhookUrl: origin ? `${origin}/api/paypal/webhook?organizationId=${organizationId}` : null,
    };
  }),
  saveGatewaySettings: organizationAdmin.input(payPalGatewaySettingsInput).mutation(async ({ ctx, input }) => {
    const organizationId = ctx.organization.organizationId;
    const { clientSecret, ...fields } = input;
    const sanitizedFields = { ...fields, tokenizeEnabled: false };
    let clientSecretCipher: string | undefined;
    if (clientSecret) {
      try {
        clientSecretCipher = encryptPayPalSecret(organizationId, clientSecret);
      } catch {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "Ask your deployment administrator to configure PAYPAL_SETTINGS_ENCRYPTION_KEY.",
        });
      }
    }
    await ctx.prisma.$transaction(
      async (tx) => {
        const saved = await getOrganizationPayPalSettings(tx, organizationId);
        const previous = resolvePayPalSettings(saved);
        const next = resolvePayPalSettings(sanitizedFields);
        if (!clientSecretCipher && !resolvePayPalSettings().clientId) {
          if (!resolvePayPalCredentials(saved)) {
            throw new TRPCError({ code: "BAD_REQUEST", message: "Enter the PayPal client secret." });
          }
          if (previous.clientId !== next.clientId || previous.environment !== next.environment) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "Enter the client secret for the new PayPal app or mode.",
            });
          }
        }
        if (
          previous.environment !== next.environment ||
          previous.clientId !== next.clientId ||
          previous.partnerMerchantId !== next.partnerMerchantId
        ) {
          const activeOrder = await tx.invoicePaymentAttempt.findFirst({
            where: {
              gateway: "paypal",
              link: { organizationId },
              OR: [
                { status: { in: payPalProcessingStatuses } },
                { status: "created", link: { expiresAt: { gt: new Date() } } },
              ],
            },
            select: { id: true },
          });
          if (activeOrder) {
            throw new TRPCError({
              code: "CONFLICT",
              message: "Wait for open PayPal orders to settle or expire before changing your app or mode.",
            });
          }
          const refundablePayment = await tx.invoicePaymentAttempt.findFirst({
            where: {
              gateway: "paypal",
              link: { organizationId },
              status: { in: ["completed", "partially_refunded"] },
              payment: { is: { reversedAt: null } },
            },
            select: { id: true },
          });
          if (refundablePayment) {
            throw new TRPCError({
              code: "CONFLICT",
              message: "Keep this PayPal app and mode for historical payments with a remaining captured balance.",
            });
          }
          await tx.payPalMerchant.updateMany({
            where: { organizationId, archivedAt: null },
            data: { archivedAt: new Date(), ready: false, cardsEnabled: false },
          });
        }
        const values = { ...sanitizedFields, ...(clientSecretCipher ? { clientSecretCipher } : {}) };
        await tx.organizationPayPalSettings.upsert({
          where: { organizationId },
          update: values,
          create: { organizationId, ...values },
        });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }),
  settings: organizationAdmin.query(async ({ ctx }) => {
    const organizationId = ctx.organization.organizationId;
    const [config, merchant, saved] = await Promise.all([
      getOrganizationPayPalConfig(ctx.prisma, organizationId),
      ctx.prisma.payPalMerchant.findUnique({ where: { organizationId } }),
      getOrganizationPayPalSettings(ctx.prisma, organizationId),
    ]);
    const current = merchant?.environment === config?.environment && !merchant?.archivedAt ? merchant : null;
    return {
      configured: Boolean(config),
      environment: config?.environment ?? null,
      connected: Boolean(current?.ready),
      started: Boolean(merchant),
      cardsEnabled: Boolean(config?.cards && current?.cardsEnabled),
      friendlyName: saved?.friendlyName ?? null,
      gatewayId: merchant?.trackingId ?? null,
      gatewayEnvironment: merchant?.environment ?? null,
      archived: Boolean(merchant?.archivedAt),
    };
  }),
  connect: organizationAdmin.mutation(async ({ ctx }) => {
    const organizationId = ctx.organization.organizationId;
    const config = await requirePayPalConfig(ctx.prisma, organizationId);
    const existing = await ctx.prisma.payPalMerchant.findUnique({ where: { organizationId } });
    const resume = existing?.environment === config.environment && !existing.archivedAt ? existing : null;
    if (resume?.ready) {
      throw new TRPCError({ code: "CONFLICT", message: "This organization is already connected to PayPal." });
    }
    const returnPath = `/o/${encodeURIComponent(ctx.organization.organization.slug)}/settings/invoicing/connected-accounts?paypal=return`;
    const trackingId = randomUUID();
    const connection = { environment: config.environment, trackingId };
    const merchant =
      resume ??
      (existing
        ? await ctx.prisma.payPalMerchant.update({
            where: { organizationId, trackingId: existing.trackingId },
            data: { ...connection, ready: false, cardsEnabled: false, merchantId: null, archivedAt: null },
          })
        : await ctx.prisma.payPalMerchant.create({ data: { organizationId, ...connection } }));
    return { gatewayId: merchant.trackingId, url: await createReferral(config, merchant.trackingId, returnPath) };
  }),
  archive: organizationAdmin.input(payPalGatewayInput).mutation(async ({ ctx, input }) => {
    await ctx.prisma.payPalMerchant.updateMany({
      where: { organizationId: ctx.organization.organizationId, trackingId: input.gatewayId, archivedAt: null },
      data: { archivedAt: new Date(), ready: false, cardsEnabled: false },
    });
  }),
  delete: organizationAdmin.input(payPalGatewayInput).mutation(async ({ ctx, input }) => {
    await ctx.prisma.payPalMerchant.deleteMany({
      where: { organizationId: ctx.organization.organizationId, trackingId: input.gatewayId },
    });
  }),
  refresh: organizationAdmin.input(payPalConnectionReturnInput.optional()).mutation(async ({ ctx, input }) => {
    const config = await requirePayPalConfig(ctx.prisma, ctx.organization.organizationId);
    const merchant = await ctx.prisma.payPalMerchant.findUnique({
      where: { organizationId: ctx.organization.organizationId },
    });
    if (!merchant || merchant.archivedAt || merchant.environment !== config.environment) return;
    if (input && input.trackingId !== merchant.trackingId) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "This PayPal setup link belongs to a different connection.",
      });
    }
    const status = await getMerchantStatus(
      config,
      merchant.trackingId,
      input?.merchantId ?? merchant.merchantId ?? undefined,
    ).catch((error: unknown) => {
      if (error instanceof PayPalRequestError && [401, 403].includes(error.status)) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "PayPal declined the seller status check. Finish granting access in PayPal, then refresh status.",
        });
      }
      throw error;
    });
    if (input && !status) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "PayPal has not verified this account for this connection yet.",
      });
    }
    await ctx.prisma.payPalMerchant.updateMany({
      where: {
        organizationId: merchant.organizationId,
        trackingId: merchant.trackingId,
        revision: merchant.revision,
        archivedAt: null,
      },
      data: status ?? { ready: false, cardsEnabled: false },
    });
  }),
  invoiceAvailability: invoiceEditor.input(payPalInvoiceInput).query(async ({ ctx, input }) => {
    const config = await getOrganizationPayPalConfig(ctx.prisma, ctx.organization.organizationId);
    if (!config) return false;
    const invoice = await ctx.prisma.invoice.findFirst({
      where: { id: input.invoiceId, organizationId: ctx.organization.organizationId },
      select: {
        status: true,
        balanceCents: true,
        currencyCode: true,
        organization: { select: { payPalMerchant: true } },
      },
    });
    const merchant = invoice?.organization.payPalMerchant;
    return (
      invoice?.status !== "void" &&
      Boolean(
        invoice &&
        merchant?.ready &&
        merchant.environment === config.environment &&
        payPalAmount(invoice.balanceCents, invoice.currencyCode) &&
        getEnabledPaymentMethods(config, merchant.cardsEnabled, invoice.currencyCode),
      )
    );
  }),
  recoverPayment: organizationAdmin.input(payPalInvoiceInput).mutation(async ({ ctx, input }) => {
    await requirePermission(ctx.prisma, ctx.user.role, "invoices", "edit");
    const config = await requirePayPalConfig(ctx.prisma, ctx.organization.organizationId);
    const reservation = await ctx.prisma.invoicePaymentReservation.findFirst({
      where: { invoiceId: input.invoiceId, invoice: { organizationId: ctx.organization.organizationId } },
      select: {
        attempt: { select: { id: true, linkId: true, gatewayAccountId: true, status: true, gatewayEnvironment: true } },
      },
    });
    if (reservation) {
      return reservation.attempt.gatewayEnvironment === config.environment
        ? recoverOrder(ctx.prisma, config, reservation.attempt).catch(checkoutError)
        : null;
    }
    const orders = await ctx.prisma.invoicePaymentAttempt.findMany({
      where: {
        gatewayEnvironment: config.environment,
        status: "created",
        link: {
          invoiceId: input.invoiceId,
          organizationId: ctx.organization.organizationId,
          expiresAt: { gt: new Date() },
        },
      },
      orderBy: { createdAt: "desc" },
      select: { id: true, linkId: true, gatewayAccountId: true, gatewayEnvironment: true, status: true },
    });
    for (const order of orders) {
      try {
        const status = await recoverOrder(ctx.prisma, config, order);
        if (status) return status;
      } catch (error) {
        if (error instanceof PayPalCheckoutError && error.code === "CONFLICT" && !error.retryable) continue;
        checkoutError(error);
      }
    }
    return null;
  }),
  createLink: invoiceEditor.input(payPalLinkInput).mutation(async ({ ctx, input }) => {
    const organizationId = ctx.organization.organizationId;
    const config = await requirePayPalConfig(ctx.prisma, organizationId);
    const recipient = await ctx.prisma.invoiceRecipient.findUnique({
      where: { organizationId_invoiceId_tenantId: { organizationId, ...input } },
      include: { invoice: { include: { organization: { include: { payPalMerchant: true } } } } },
    });
    if (!recipient) throw new TRPCError({ code: "NOT_FOUND", message: "Invoice recipient not found." });
    const { invoice } = recipient;
    const merchant = invoice.organization.payPalMerchant;
    if (
      invoice.status === "void" ||
      !merchant?.ready ||
      merchant.environment !== config.environment ||
      !payPalAmount(invoice.balanceCents, invoice.currencyCode) ||
      !getEnabledPaymentMethods(config, merchant.cardsEnabled, invoice.currencyCode)
    ) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "This invoice cannot accept PayPal payments." });
    }
    const token = randomBytes(32).toString("base64url");
    await ctx.prisma.invoicePaymentLink.create({
      data: {
        id: tokenHash(token),
        organizationId,
        ...input,
        gateway: "paypal",
        gatewayAccountReference: merchant.trackingId,
        expiresAt: new Date(Date.now() + linkLifetime),
      },
    });
    return { token };
  }),
  checkout: publicProcedure.input(payPalCheckoutInput).mutation(async ({ ctx, input }) => {
    const link = await getLink(ctx.prisma, input.token);
    const invoice = link.recipient.invoice;
    const currentOrder = link.attempts[0];
    const config = await getOrganizationPayPalConfig(ctx.prisma, link.organizationId);
    const merchant = invoice.organization.payPalMerchant;
    const methods = config && merchant && getEnabledPaymentMethods(config, merchant.cardsEnabled, invoice.currencyCode);
    const payable =
      invoice.status !== "void" &&
      !invoice.paymentReservation &&
      config &&
      merchant?.ready &&
      merchant.merchantId &&
      merchant.trackingId === link.gatewayAccountReference &&
      merchant.environment === config.environment &&
      payPalAmount(invoice.balanceCents, invoice.currencyCode);
    return {
      invoiceNumber: formatInvoiceNumber(invoice.invoiceNumber),
      recipientName: invoice.organization.name,
      currency: invoice.currencyCode,
      balanceCents: invoice.balanceCents,
      allowPartialPayments: invoice.lease.allowPartialPayments,
      invoiceStatus: invoice.status,
      processing: Boolean(invoice.paymentReservation),
      order:
        currentOrder && currentOrder.gatewayEnvironment === config?.environment
          ? {
              id: currentOrder.id,
              status: currentOrder.status,
              amountCents: currentOrder.amountCents,
              captureId: currentOrder.captureId,
            }
          : null,
      checkout:
        payable && config && merchant?.merchantId && methods
          ? {
              clientId: config.clientId,
              attributionId: config.attributionId,
              merchantId: merchant.merchantId,
              environment: config.environment,
              ...methods,
              tokenizeEnabled: config.tokenizeEnabled,
            }
          : null,
    };
  }),
  cardToken: publicProcedure.input(payPalCheckoutInput).mutation(async ({ ctx, input }) => {
    const link = await getLink(ctx.prisma, input.token);
    const config = await requirePayPalConfig(ctx.prisma, link.organizationId);
    const invoice = link.recipient.invoice;
    const merchant = invoice.organization.payPalMerchant;
    if (
      !config.cards ||
      !merchant?.cardsEnabled ||
      !merchant.ready ||
      merchant.trackingId !== link.gatewayAccountReference ||
      merchant.environment !== config.environment ||
      invoice.status === "void" ||
      !payPalAmount(invoice.balanceCents, invoice.currencyCode)
    ) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Card payments are unavailable." });
    }
    return getClientToken(config);
  }),
  createOrder: publicProcedure.input(payPalCreateOrderInput).mutation(async ({ ctx, input }) => {
    const link = await getLink(ctx.prisma, input.token);
    const config = await requirePayPalConfig(ctx.prisma, link.organizationId);
    const invoice = link.recipient.invoice;
    const merchant = invoice.organization.payPalMerchant;
    const amount = payPalAmount(input.amountCents, invoice.currencyCode);
    if (
      invoice.status === "void" ||
      invoice.paymentReservation ||
      (input.invoiceBalanceCents !== undefined && input.invoiceBalanceCents !== invoice.balanceCents) ||
      input.amountCents > invoice.balanceCents ||
      !amount ||
      !merchant?.ready ||
      !merchant.merchantId ||
      merchant.trackingId !== link.gatewayAccountReference ||
      merchant.environment !== config.environment ||
      (input.method === "wallet" && !config.payPalEnabled && !config.creditEnabled) ||
      (input.method === "card" && (!config.cards || !merchant.cardsEnabled)) ||
      (input.method === "venmo" && (!config.venmoEnabled || invoice.currencyCode !== "USD"))
    ) {
      throw new TRPCError({
        code: "CONFLICT",
        message: "The payment is no longer available. Refresh the invoice and try again.",
      });
    }
    if (!invoice.lease.allowPartialPayments && input.amountCents !== invoice.balanceCents) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "This lease requires the invoice to be paid in full." });
    }
    const merchantId = merchant.merchantId;
    const order = await createPayPalOrder(config, {
      amount,
      currencyCode: invoice.currencyCode,
      invoiceNumber: formatInvoiceNumber(invoice.invoiceNumber),
      merchantId,
      method: input.method,
    });
    await ctx.prisma.$transaction(
      async (tx) => {
        const currentMerchant = await tx.payPalMerchant.findFirst({
          where: {
            organizationId: link.organizationId,
            trackingId: merchant.trackingId,
            merchantId,
            revision: merchant.revision,
            environment: config.environment,
            ready: true,
            archivedAt: null,
          },
          select: { organizationId: true },
        });
        if (!currentMerchant) {
          throw new TRPCError({
            code: "CONFLICT",
            message: "The PayPal connection changed. Refresh the invoice and try again.",
          });
        }
        await tx.invoicePaymentAttempt.create({
          data: {
            id: order.id,
            linkId: link.id,
            gateway: "paypal",
            gatewayEnvironment: config.environment,
            gatewayAccountId: merchantId,
            gatewayStatus: "CREATED",
            amountCents: input.amountCents,
            invoiceBalanceCents: invoice.balanceCents,
            currencyCode: invoice.currencyCode,
            nextCheckAt: new Date(Date.now() + payPalCheckIntervalMs),
          },
        });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
    return { orderId: order.id };
  }),
  confirm: publicProcedure.input(payPalCaptureInput).mutation(async ({ ctx, input }) => {
    const link = await getLink(ctx.prisma, input.token);
    const config = await requirePayPalConfig(ctx.prisma, link.organizationId);
    const order = await ctx.prisma.invoicePaymentAttempt.findFirst({
      where: { id: input.orderId, linkId: link.id, gatewayEnvironment: config.environment },
      select: { id: true, linkId: true, gatewayAccountId: true, gatewayEnvironment: true, status: true },
    });
    if (!order) throw new TRPCError({ code: "NOT_FOUND", message: "Payment order not found." });
    const status = await recoverOrder(ctx.prisma, config, order).catch(checkoutError);
    return { status: status ?? "created" };
  }),
});
