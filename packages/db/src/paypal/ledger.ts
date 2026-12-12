import {
  formatInvoiceNumber,
  getBillingCalendarDate,
  getReceivableStatus,
  type payPalCaptureSchema,
  type payPalOrderSchema,
} from "@parcelis/schemas";
import { Prisma, type PrismaClient } from "@prisma/client";
import {
  capturePayPalOrder,
  centsFromPayPal,
  getPayPalOrder,
  PayPalRequestError,
  type PayPalConnection,
} from "./client.ts";

const invoiceInclude = {
  organization: { select: { timeZone: true } },
  lease: { select: { allowPartialPayments: true } },
} as const;
const orderInclude = {
  link: { include: { recipient: { include: { invoice: { include: invoiceInclude } } } } },
} as const;
type CheckoutOrder = Prisma.InvoicePaymentAttemptGetPayload<{ include: typeof orderInclude }>;
type Capture = ReturnType<typeof payPalCaptureSchema.parse>;
type PayPalOrder = ReturnType<typeof payPalOrderSchema.parse>;
type RecoverableOrder = Pick<CheckoutOrder, "id" | "linkId" | "gatewayAccountId" | "status" | "gatewayEnvironment">;
type Adjustment = { id: string; currencyCode: string; amountCents: number; reversal: boolean };
const refundedCaptureStatuses = ["PARTIALLY_REFUNDED", "REFUNDED"];

async function serializable<T>(prisma: PrismaClient, work: (tx: Prisma.TransactionClient) => Promise<T>) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await prisma.$transaction(work, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2034" || attempt === 2)
        throw error;
    }
  }
}

export class PayPalCheckoutError extends Error {
  readonly code: "CONFLICT" | "NOT_FOUND";
  readonly retryable: boolean;

  constructor(code: "CONFLICT" | "NOT_FOUND", message: string, retryable = false) {
    super(message);
    this.code = code;
    this.retryable = retryable;
  }
}

function verifyCapture(order: CheckoutOrder, capture: Capture, merchantId: string) {
  if (
    order.gatewayAccountId !== merchantId ||
    capture.amount.currency_code !== order.currencyCode ||
    centsFromPayPal(capture.amount.value) !== order.amountCents ||
    (order.captureId !== null && order.captureId !== capture.id)
  )
    throw new Error("PayPal capture does not match the saved invoice order.");
}

async function reserveInvoice(prisma: PrismaClient, orderId: string, linkId: string, config: PayPalConnection) {
  try {
    return await serializable(prisma, async (tx) => {
      const order = await tx.invoicePaymentAttempt.findFirst({
        where: { id: orderId, linkId, gatewayEnvironment: config.environment },
        include: orderInclude,
      });
      if (!order) throw new PayPalCheckoutError("NOT_FOUND", "Payment order not found.");
      if (order.status !== "created") return order;
      const { invoice } = order.link.recipient;
      const merchant = await tx.payPalMerchant.findUnique({ where: { organizationId: invoice.organizationId } });
      if (
        !merchant?.ready ||
        merchant.trackingId !== order.link.gatewayAccountReference ||
        merchant.merchantId !== order.gatewayAccountId ||
        merchant.environment !== config.environment
      ) {
        throw new PayPalCheckoutError(
          "CONFLICT",
          "The receiving PayPal account has changed. Ask for a new payment link.",
        );
      }
      if (
        order.link.expiresAt <= new Date() ||
        invoice.status === "void" ||
        invoice.balanceCents !== (order.invoiceBalanceCents ?? order.amountCents) ||
        order.amountCents > invoice.balanceCents ||
        (!invoice.lease.allowPartialPayments && order.amountCents !== invoice.balanceCents) ||
        invoice.currencyCode !== order.currencyCode
      ) {
        throw new PayPalCheckoutError(
          "CONFLICT",
          "The invoice changed during checkout. Refresh the invoice and try again.",
        );
      }
      await tx.invoicePaymentReservation.create({
        data: { invoiceId: invoice.id, balanceCents: invoice.balanceCents, orderId },
      });
      return tx.invoicePaymentAttempt.update({
        where: { id: orderId },
        data: { status: "capturing", nextCheckAt: order.nextCheckAt ?? new Date() },
        include: orderInclude,
      });
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2003"].includes(error.code)) {
      throw new PayPalCheckoutError(
        "CONFLICT",
        "A payment is already in progress or the invoice balance changed. Refresh and try again.",
        true,
      );
    }
    throw error;
  }
}

async function updateInvoiceActivity(
  tx: Prisma.TransactionClient,
  invoice: CheckoutOrder["link"]["recipient"]["invoice"],
  action: string,
  metadata: Prisma.InputJsonObject,
) {
  await tx.activityEvent.create({
    data: {
      organizationId: invoice.organizationId,
      subjectType: "invoice",
      subjectId: invoice.id,
      subjectLabel: `Invoice ${invoice.invoiceNumber}`,
      subjectReference: formatInvoiceNumber(invoice.invoiceNumber),
      propertyId: invoice.propertyId,
      action,
      actorLabel: "PayPal",
      metadata,
    },
  });
}

export async function applyCapture(
  prisma: PrismaClient,
  config: PayPalConnection,
  orderId: string,
  capture: Capture,
  merchantId: string,
) {
  return serializable(prisma, async (tx) => {
    const order = await tx.invoicePaymentAttempt.findFirst({
      where: { id: orderId, gatewayEnvironment: config.environment },
      include: orderInclude,
    });
    if (!order || order.status === "created") return null;
    verifyCapture(order, capture, merchantId);
    if (order.paymentId) {
      return refundedCaptureStatuses.includes(capture.status) && order.status !== "reversed" ? "capturing" : order.status;
    }
    if (order.status === "failed") return order.status;

    if (capture.status === "PENDING") {
      await tx.invoicePaymentAttempt.update({
        where: { id: order.id },
        data: { status: "pending", gatewayStatus: capture.status, captureId: capture.id },
      });
      return "pending";
    }
    if (["DECLINED", "DENIED", "FAILED"].includes(capture.status)) {
      await tx.invoicePaymentReservation.deleteMany({ where: { orderId } });
      await tx.invoicePaymentAttempt.update({
        where: { id: order.id },
        data: { status: "failed", gatewayStatus: capture.status, captureId: capture.id, nextCheckAt: null },
      });
      return "failed";
    }
    if (!["COMPLETED", "PARTIALLY_REFUNDED", "REFUNDED"].includes(capture.status)) return order.status;

    const { invoice, tenantId } = order.link.recipient;
    const paidOn = capture.create_time ? new Date(capture.create_time) : new Date();
    const balanceCents = invoice.balanceCents - order.amountCents;
    const paidInFull = balanceCents === 0;
    await tx.invoicePaymentReservation.delete({ where: { orderId } });
    const payment = await tx.invoicePayment.create({
      data: {
        organizationId: invoice.organizationId,
        invoiceId: invoice.id,
        tenantId,
        amountCents: order.amountCents,
        paidOn,
        paymentMethod: "paypal",
      },
    });
    await tx.invoice.update({
      where: { id: invoice.id },
      data: {
        balanceCents,
        status: getReceivableStatus(
          { ...invoice, balanceCents },
          getBillingCalendarDate(invoice.organization.timeZone),
        ),
        paidOn: paidInFull ? paidOn : null,
        paidByTenantId: paidInFull ? tenantId : null,
        paymentMethod: paidInFull ? "paypal" : null,
      },
    });
    const refunded = refundedCaptureStatuses.includes(capture.status);
    await tx.invoicePaymentAttempt.update({
      where: { id: orderId },
      data: {
        status: refunded ? "capturing" : "completed",
        gatewayStatus: capture.status,
        captureId: capture.id,
        paymentId: payment.id,
        nextCheckAt: refunded ? new Date(Date.now() + 30_000) : null,
      },
    });
    await updateInvoiceActivity(tx, invoice, "invoice.payment_recorded", {
      paymentId: payment.id,
      amountCents: order.amountCents,
      paymentMethod: "paypal",
      paidOn: paidOn.toISOString(),
      tenantId,
      captureId: capture.id,
    });
    return refunded ? "capturing" : "completed";
  });
}

async function failUncapturedOrder(prisma: PrismaClient, orderId: string, gatewayStatus = "FAILED") {
  return serializable(prisma, async (tx) => {
    const changed = await tx.invoicePaymentAttempt.updateMany({
      where: { id: orderId, status: { in: ["created", "capturing", "pending"] } },
      data: { status: "failed", gatewayStatus, nextCheckAt: null },
    });
    if (changed.count) await tx.invoicePaymentReservation.deleteMany({ where: { orderId } });
    return changed.count
      ? "failed"
      : (await tx.invoicePaymentAttempt.findUniqueOrThrow({ where: { id: orderId } })).status;
  });
}

function getOrderCapture(result: PayPalOrder, fallbackMerchantId?: string) {
  const unit = result.purchase_units?.length === 1 ? result.purchase_units[0] : undefined;
  const captures = unit?.payments?.captures;
  const capture = captures?.length === 1 ? captures[0] : undefined;
  const merchantId = unit?.payee?.merchant_id ?? fallbackMerchantId;
  return capture && merchantId ? { capture, merchantId, refunds: unit?.payments?.refunds ?? [] } : null;
}

export async function reconcileOrder(
  prisma: PrismaClient,
  config: PayPalConnection,
  order: { id: string; status: string; gatewayAccountId: string },
  result: PayPalOrder,
) {
  if (result.id !== order.id) throw new Error("Unexpected PayPal order.");
  const captured = getOrderCapture(result, order.gatewayAccountId);
  if (captured) {
    const { capture, merchantId, refunds } = captured;
    const status = (await applyCapture(prisma, config, order.id, capture, merchantId)) ?? order.status;
    if (status !== "capturing" || !refundedCaptureStatuses.includes(capture.status)) return status;

    const completedRefunds = new Map<string, number>();
    const currencyCode = capture.amount.currency_code;
    for (const refund of refunds) {
      if (refund.status !== "COMPLETED" || !refund.id || refund.amount?.currency_code !== currencyCode) continue;
      const amountCents = centsFromPayPal(refund.amount.value);
      if (amountCents && amountCents > 0) completedRefunds.set(refund.id, amountCents);
    }
    const capturedAmount = centsFromPayPal(capture.amount.value);
    const refundTotal = [...completedRefunds.values()].reduce((total, amount) => total + amount, 0);
    if (
      !refundTotal ||
      capturedAmount === null ||
      refundTotal > capturedAmount ||
      (capture.status === "REFUNDED" && refundTotal !== capturedAmount)
    ) {
      return status;
    }

    return serializable(prisma, async (tx) => {
      for (const [id, amountCents] of completedRefunds) {
        const applied = await applyAdjustmentInTransaction(tx, order.id, capture.id, config.environment, {
          id: `refund:${id}`,
          currencyCode,
          amountCents,
          reversal: false,
        });
        if (!applied) throw new Error("PayPal refund capture has not been recorded yet.");
      }
      const updated = await tx.invoicePaymentAttempt.findUniqueOrThrow({
        where: { id: order.id },
        select: { status: true },
      });
      return updated.status;
    });
  }
  if (result.status === "VOIDED") return failUncapturedOrder(prisma, order.id, "VOIDED");
  return order.status;
}

async function captureApprovedOrder(prisma: PrismaClient, config: PayPalConnection, orderId: string, linkId: string) {
  const order = await reserveInvoice(prisma, orderId, linkId, config);
  if (order.status === "pending") {
    return reconcileOrder(prisma, config, order, await getPayPalOrder(config, order.id, order.gatewayAccountId));
  }
  if (order.status !== "capturing") return order.status;
  try {
    const result = await capturePayPalOrder(config, order.id, order.gatewayAccountId);
    const status = await reconcileOrder(prisma, config, order, result);
    if (status !== "capturing") return status;
  } catch (error) {
    if (error instanceof PayPalRequestError && error.status === 422 && error.issue === "INSTRUMENT_DECLINED") {
      await failUncapturedOrder(prisma, orderId, error.issue);
      throw new PayPalCheckoutError(
        "CONFLICT",
        "PayPal declined this funding source. Choose another funding source and try again.",
        true,
      );
    }
    if (
      error instanceof PayPalRequestError &&
      error.status === 422 &&
      ["PAYER_CANNOT_PAY", "ORDER_EXPIRED"].includes(error.issue ?? "")
    ) {
      return failUncapturedOrder(prisma, order.id, error.issue ?? "FAILED");
    }
    // A timeout or an ambiguous response can follow a successful capture.
  }
  const result = await getPayPalOrder(config, order.id, order.gatewayAccountId);
  return reconcileOrder(prisma, config, order, result);
}

export const payPalUnresolvedStatuses = ["created", "capturing", "pending"];
export const payPalProcessingStatuses = ["capturing", "pending"];

export async function recoverOrder(prisma: PrismaClient, config: PayPalConnection, order: RecoverableOrder) {
  if (!payPalUnresolvedStatuses.includes(order.status)) return order.status;
  const result = await getPayPalOrder(config, order.id, order.gatewayAccountId).catch((error: unknown) => {
    if (order.status === "created" && error instanceof PayPalRequestError && error.status === 404) return null;
    throw error;
  });
  if (!result) return null;
  if (result.id !== order.id) throw new Error("Unexpected PayPal order.");
  const captured = getOrderCapture(result, order.gatewayAccountId);
  if (!captured && result.status === "APPROVED" && order.status !== "pending") {
    return captureApprovedOrder(prisma, config, order.id, order.linkId);
  }
  const current =
    order.status === "created" && captured ? await reserveInvoice(prisma, order.id, order.linkId, config) : order;
  const status = await reconcileOrder(prisma, config, current, result);
  return status === "created" ? null : status;
}

export async function applyAdjustment(
  prisma: PrismaClient,
  orderId: string,
  captureId: string,
  environment: string,
  adjustment: Adjustment,
) {
  return serializable(prisma, (tx) => applyAdjustmentInTransaction(tx, orderId, captureId, environment, adjustment));
}

async function applyAdjustmentInTransaction(
  tx: Prisma.TransactionClient,
  orderId: string,
  captureId: string,
  environment: string,
  adjustment: Adjustment,
) {
  const order = await tx.invoicePaymentAttempt.findFirst({
    where: { id: orderId, captureId, gatewayEnvironment: environment },
    include: { ...orderInclude, payment: true },
  });
  if (!order?.payment) return false;
  if (await tx.invoicePaymentAdjustment.findUnique({ where: { id: adjustment.id } })) return true;

  const { invoice } = order.link.recipient;
  const payment = order.payment;
  if (payment.reversedAt) return true;
  if (
    adjustment.currencyCode !== order.currencyCode ||
    adjustment.amountCents <= 0 ||
    adjustment.amountCents > order.amountCents ||
    invoice.status === "void"
  ) {
    throw new Error("PayPal adjustment does not match the saved invoice order.");
  }

  const amountCents = Math.min(payment.amountCents, adjustment.amountCents);
  if (!adjustment.reversal && amountCents !== adjustment.amountCents) {
    throw new Error("PayPal refund exceeds the remaining captured amount.");
  }
  const balanceCents = invoice.balanceCents + amountCents;
  if (balanceCents > invoice.amountCents) throw new Error("PayPal adjustment exceeds the invoice total.");

  const reason = adjustment.reversal ? "PayPal reversed the payment." : "PayPal refunded the payment.";
  const full = amountCents === payment.amountCents;
  const reservation = await tx.invoicePaymentReservation.findUnique({
    where: { invoiceId: invoice.id },
    select: { orderId: true },
  });
  await tx.invoicePaymentAdjustment.create({ data: { id: adjustment.id, orderId: order.id, amountCents } });
  await tx.invoicePayment.update({
    where: { id: payment.id },
    data: full
      ? { reversedAt: new Date(), reversedByName: "PayPal", reversalReason: reason }
      : { amountCents: { decrement: amountCents } },
  });
  // Keep the same order reserved as the invoice balance changes within this transaction.
  if (reservation) await tx.invoicePaymentReservation.delete({ where: { invoiceId: invoice.id } });
  await tx.invoice.update({
    where: { id: invoice.id },
    data: {
      balanceCents,
      paidOn: null,
      paidByTenantId: null,
      paymentMethod: null,
      status: getReceivableStatus(
        { ...invoice, balanceCents },
        getBillingCalendarDate(invoice.organization.timeZone),
      ),
    },
  });
  if (reservation) {
    await tx.invoicePaymentReservation.create({
      data: { invoiceId: invoice.id, balanceCents, orderId: reservation.orderId },
    });
  }
  await tx.invoicePaymentAttempt.update({
    where: { id: order.id },
    data: { status: full ? "reversed" : "partially_refunded", nextCheckAt: null },
  });
  await updateInvoiceActivity(tx, invoice, full ? "invoice.payment_reversed" : "invoice.payment_refunded", {
    paymentId: payment.id,
    amountCents,
    reason,
    captureId,
    adjustmentId: adjustment.id,
  });
  return true;
}
