import type { PrismaClient } from "@parcelis/db";
import { applyAdjustment, applyCapture, centsFromPayPal, reconcileOrder, recoverOrder } from "@parcelis/db/paypal";
import { payPalCaptureSchema } from "@parcelis/schemas";
import { z } from "zod";
import { getMerchantStatus, getPayPalOrder, type PayPalConfig, type PayPalWebhook } from "./client";

const references = z.object({
  links: z.array(z.object({ href: z.string(), rel: z.string() })).optional(),
  supplementary_data: z
    .object({
      related_ids: z.object({ order_id: z.string().optional(), capture_id: z.string().optional() }),
    })
    .optional(),
});

function getReference(resource: z.infer<typeof references>, path: string) {
  const url = URL.parse(resource.links?.find(({ rel }) => rel === "up")?.href ?? "");
  const id = url?.pathname.startsWith(path) ? url.pathname.slice(path.length) : "";
  return id && /^[A-Z0-9]+$/.test(id) ? id : null;
}

const statusResource = z.object({
  merchant_id: z.string().optional(),
  merchant_id_in_paypal: z.string().optional(),
  tracking_id: z.string().optional(),
  partner_client_id: z.string().optional(),
});

const adjustmentResource = z.object({
  id: z.string(),
  status: z.string().optional(),
  amount: z.object({ currency_code: z.string(), value: z.string() }).optional(),
});

export async function handlePayPalWebhook(
  prisma: PrismaClient,
  config: PayPalConfig,
  event: PayPalWebhook,
  organizationId?: number,
) {
  const linkScope = organizationId === undefined ? {} : { link: { organizationId } };
  const merchantScope = organizationId === undefined ? {} : { organizationId };
  if (event.event_type === "CHECKOUT.ORDER.APPROVED") {
    if (!event.resource.id) return;
    const order = await prisma.invoicePaymentAttempt.findFirst({
      where: {
        id: event.resource.id,
        gatewayEnvironment: config.environment,
        link: { ...linkScope.link, expiresAt: { gt: new Date() } },
      },
    });
    if (order) await recoverOrder(prisma, config, order);
    return;
  }

  if (event.event_type === "MERCHANT.ONBOARDING.COMPLETED" || event.event_type === "MERCHANT.PARTNER-CONSENT.REVOKED") {
    const resource = statusResource.parse(event.resource);
    if (resource.partner_client_id && resource.partner_client_id !== config.clientId) return;
    const merchantId = resource.merchant_id ?? resource.merchant_id_in_paypal;
    const scope = resource.tracking_id ? { trackingId: resource.tracking_id } : merchantId ? { merchantId } : null;
    if (!scope) return;
    const merchant = await prisma.payPalMerchant.findFirst({
      where: { ...scope, ...merchantScope, environment: config.environment, archivedAt: null },
    });
    if (!merchant) return;
    const revoked = event.event_type === "MERCHANT.PARTNER-CONSENT.REVOKED";
    const status = revoked
      ? { ready: false, cardsEnabled: false, revision: { increment: 1 } }
      : await getMerchantStatus(config, merchant.trackingId, merchantId);
    if (status)
      await prisma.payPalMerchant.updateMany({
        where: {
          organizationId: merchant.organizationId,
          trackingId: merchant.trackingId,
          archivedAt: null,
          ...(revoked ? {} : { revision: merchant.revision }),
        },
        data: status,
      });
    return;
  }

  const captureStates: Record<string, string> = {
    "PAYMENT.CAPTURE.COMPLETED": "COMPLETED",
    "PAYMENT.CAPTURE.PENDING": "PENDING",
    "PAYMENT.CAPTURE.DENIED": "DENIED",
    "PAYMENT.CAPTURE.DECLINED": "DECLINED",
  };
  const expectedState = captureStates[event.event_type];
  const refund = event.event_type === "PAYMENT.CAPTURE.REFUNDED";
  const reversal = event.event_type === "PAYMENT.CAPTURE.REVERSED";
  if (!expectedState && !refund && !reversal) return;

  const resource = references.parse(event.resource);
  const ids = resource.supplementary_data?.related_ids;
  const orderId = ids?.order_id ?? getReference(resource, "/v2/checkout/orders/");
  const captureId =
    ids?.capture_id ??
    getReference(resource, "/v2/payments/captures/") ??
    (refund || (reversal && event.resource_type === "refund") ? null : event.resource.id);
  const order = await prisma.invoicePaymentAttempt.findFirst({
    where: {
      gatewayEnvironment: config.environment,
      ...linkScope,
      OR: [...(orderId ? [{ id: orderId }] : []), ...(captureId ? [{ captureId }] : [])],
    },
  });
  if (!order) {
    // An adjustment can arrive before the capture-completed notification identifies the capture.
    if ((refund || reversal) && captureId) {
      throw new Error(`PayPal ${refund ? "refund" : "reversal"} capture is not available yet.`);
    }
    return;
  }

  if (expectedState) {
    const payload = payPalCaptureSchema
      .extend({ payee: z.object({ merchant_id: z.string() }).optional() })
      .safeParse(event.resource);
    if (payload.success && payload.data.status === expectedState && payload.data.payee) {
      await applyCapture(prisma, config, order.id, payload.data, payload.data.payee.merchant_id);
    } else {
      await reconcileOrder(prisma, config, order, await getPayPalOrder(config, order.id, order.gatewayAccountId));
    }
    return;
  }

  const adjustment = adjustmentResource.parse(event.resource);
  if (refund && adjustment.status !== "COMPLETED") return;
  const amountCents = adjustment.amount
    ? centsFromPayPal(adjustment.amount.value)
    : reversal
      ? order.amountCents
      : null;
  if (!captureId || amountCents === null || (order.captureId && order.captureId !== captureId)) {
    throw new Error("PayPal adjustment is missing matching capture details.");
  }
  if (!order.paymentId) {
    await reconcileOrder(prisma, config, order, await getPayPalOrder(config, order.id, order.gatewayAccountId));
  }
  if (
    !(await applyAdjustment(prisma, order.id, captureId, config.environment, {
      id: refund || adjustment.id !== captureId ? `refund:${adjustment.id}` : `reversal:${captureId}`,
      currencyCode: adjustment.amount?.currency_code ?? order.currencyCode,
      amountCents,
      reversal,
    }))
  )
    throw new Error("PayPal adjustment capture has not been recorded yet.");
}
