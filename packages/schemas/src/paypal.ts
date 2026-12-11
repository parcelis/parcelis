import { z } from "zod";

export const payPalConnectionReturnInput = z.object({
  trackingId: z.uuid(),
  merchantId: z.string().regex(/^[A-Z0-9]{8,32}$/),
});
export const payPalGatewayInput = z.object({ gatewayId: z.uuid() });
const payPalCredential = z.string().trim().min(1).max(512);
export const payPalGatewaySettingsInput = z.object({
  friendlyName: z.string().trim().min(1).max(64).nullish(),
  environment: z.enum(["sandbox", "live"]),
  clientId: payPalCredential,
  clientSecret: payPalCredential.optional(),
  partnerMerchantId: payPalCredential,
  partnerAttributionId: payPalCredential,
  webhookId: payPalCredential,
  cardsEnabled: z.boolean(),
  payPalEnabled: z.boolean(),
  venmoEnabled: z.boolean(),
  creditEnabled: z.boolean(),
  tokenizeEnabled: z.boolean(),
});
export const payPalInvoiceInput = z.object({ invoiceId: z.number().int().positive() });
export const payPalLinkInput = payPalInvoiceInput.extend({ tenantId: z.number().int().positive() });
export const payPalCheckoutInput = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });
export const payPalCreateOrderInput = payPalCheckoutInput.extend({
  amountCents: z.number().int().positive().max(2_147_483_647),
  invoiceBalanceCents: z.number().int().positive().max(2_147_483_647).optional(),
  method: z.enum(["wallet", "card", "venmo"]),
});
export type PayPalCheckoutMethod = z.infer<typeof payPalCreateOrderInput>["method"];
export const payPalCaptureInput = payPalCheckoutInput.extend({
  orderId: z.string().regex(/^[A-Z0-9]{6,64}$/),
});

export function payPalUsesWholeUnits(currency: string) {
  return currency === "HUF" || currency === "JPY" || currency === "TWD";
}

export function centsFromPayPal(value: string) {
  if (!/^\d+(\.\d{1,2})?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(cents) ? cents : null;
}

export const payPalErrorResponse = z.object({ details: z.array(z.object({ issue: z.string() })).optional() });
export const payPalTokenResponse = z.object({ access_token: z.string(), expires_in: z.number() });
const money = z.object({ currency_code: z.string(), value: z.string() });
export const payPalCaptureSchema = z.object({
  id: z.string(),
  status: z.string(),
  amount: money,
  create_time: z.iso.datetime({ offset: true }).optional(),
});
const payPalRefundSchema = z.object({
  id: z.string().optional(),
  status: z.string().optional(),
  amount: money.optional(),
});
export const payPalOrderSchema = z.object({
  id: z.string(),
  status: z.string(),
  purchase_units: z
    .array(
      z.object({
        payee: z.object({ merchant_id: z.string() }).optional(),
        payments: z
          .object({ captures: z.array(payPalCaptureSchema).optional(), refunds: z.array(payPalRefundSchema).optional() })
          .optional(),
      }),
    )
    .optional(),
});
