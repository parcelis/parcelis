import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@parcelis/db";
import {
  getOrganizationPayPalSettings,
  getPayPalConnection,
  payPalRequest,
  PayPalRequestError,
  resolvePayPalSettings,
} from "@parcelis/db/paypal";
import { payPalOrderSchema, payPalUsesWholeUnits, type PayPalCheckoutMethod } from "@parcelis/schemas";
import { TRPCError } from "@trpc/server";
import { z } from "zod";

export { getPayPalOrder, PayPalRequestError } from "@parcelis/db/paypal";

export function getPayPalConfig(settings?: Awaited<ReturnType<typeof getOrganizationPayPalSettings>>) {
  const connection = getPayPalConnection(settings);
  const {
    partnerMerchantId: partnerId,
    webhookId,
    cardsEnabled: cards,
    payPalEnabled,
    venmoEnabled,
    creditEnabled,
    tokenizeEnabled,
  } = resolvePayPalSettings(settings);
  const publicUrl = URL.parse(process.env.NEXTAUTH_URL ?? "");
  if (
    !connection ||
    !partnerId ||
    !webhookId ||
    !publicUrl ||
    (publicUrl.protocol !== "https:" && !(connection.environment === "sandbox" && publicUrl.protocol === "http:"))
  )
    return null;
  return {
    ...connection,
    partnerId,
    webhookId,
    origin: publicUrl.origin,
    checkoutOrigin: connection.environment === "live" ? "https://www.paypal.com" : "https://www.sandbox.paypal.com",
    cards,
    payPalEnabled,
    venmoEnabled,
    creditEnabled,
    tokenizeEnabled,
  };
}

export type PayPalConfig = NonNullable<ReturnType<typeof getPayPalConfig>>;

export async function getOrganizationPayPalConfig(prisma: PrismaClient, organizationId: number) {
  return getPayPalConfig(await getOrganizationPayPalSettings(prisma, organizationId));
}

export async function requirePayPalConfig(prisma: PrismaClient, organizationId: number) {
  const config = await getOrganizationPayPalConfig(prisma, organizationId);
  if (!config) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "PayPal is unavailable." });
  return config;
}

const linksSchema = z.object({ links: z.array(z.object({ rel: z.string(), href: z.string() })) });
const sellerTrackingSchema = z.object({ merchant_id: z.string(), tracking_id: z.string() });
const merchantSchema = z.object({
  merchant_id: z.string(),
  tracking_id: z.string(),
  payments_receivable: z.boolean(),
  primary_email_confirmed: z.boolean(),
  capabilities: z.array(z.object({ name: z.string(), status: z.string() })).optional(),
  oauth_integrations: z
    .array(
      z.object({
        oauth_third_party: z.array(z.object({ partner_client_id: z.string(), scopes: z.array(z.string()) })).optional(),
      }),
    )
    .optional(),
});

export async function createReferral(config: PayPalConfig, trackingId: string, returnPath: string) {
  const { links } = await payPalRequest(config, "/v2/customer/partner-referrals", linksSchema, {
    body: {
      tracking_id: trackingId,
      partner_config_override: { return_url: new URL(returnPath, config.origin).href },
      operations: [
        {
          operation: "API_INTEGRATION",
          api_integration_preference: {
            rest_api_integration: {
              integration_method: "PAYPAL",
              integration_type: "THIRD_PARTY",
              third_party_details: { features: ["PAYMENT", "REFUND", "ACCESS_MERCHANT_INFORMATION"] },
            },
          },
        },
      ],
      products: [config.cards ? "PPCP" : "EXPRESS_CHECKOUT"],
      legal_consents: [{ type: "SHARE_DATA_CONSENT", granted: true }],
    },
  });
  const url = URL.parse(links.find(({ rel }) => rel === "action_url")?.href ?? "");
  if (!url || url.origin !== config.checkoutOrigin || url.username || url.password) throw new PayPalRequestError(502);
  url.searchParams.set("displayMode", "minibrowser");
  return url.href;
}

export async function getMerchantStatus(config: PayPalConfig, trackingId: string, merchantId?: string) {
  const path = `/v1/customer/partners/${encodeURIComponent(config.partnerId)}/merchant-integrations`;
  try {
    if (!merchantId) {
      const result = await payPalRequest(
        config,
        `${path}?tracking_id=${encodeURIComponent(trackingId)}`,
        sellerTrackingSchema,
      );
      if (result.tracking_id !== trackingId) return null;
      merchantId = result.merchant_id;
    }
    if (!/^[A-Z0-9]{8,32}$/.test(merchantId)) return null;
    const merchant = await payPalRequest(config, `${path}/${encodeURIComponent(merchantId)}`, merchantSchema, {
      merchantId,
    });
    if (merchant.tracking_id !== trackingId || merchant.merchant_id !== merchantId) return null;
    const scopes =
      merchant.oauth_integrations
        ?.flatMap((integration) => integration.oauth_third_party ?? [])
        .find((integration) => integration.partner_client_id === config.clientId)?.scopes ?? [];
    const ready =
      merchant.payments_receivable &&
      merchant.primary_email_confirmed &&
      scopes.includes("https://uri.paypal.com/services/payments/payment/authcapture");
    return {
      merchantId,
      ready,
      cardsEnabled:
        ready &&
        Boolean(
          merchant.capabilities?.some(({ name, status }) => name === "CUSTOM_CARD_PROCESSING" && status === "ACTIVE"),
        ),
    };
  } catch (error) {
    if (error instanceof PayPalRequestError && error.status === 404) return null;
    throw error;
  }
}

const supportedCurrencies = new Set(
  "AUD BRL CAD CHF CNY CZK DKK EUR GBP HKD HUF ILS JPY MYR MXN NOK NZD PHP PLN SEK SGD THB TWD USD".split(" "),
);
export function payPalAmount(cents: number, currency: string) {
  if (!supportedCurrencies.has(currency) || !Number.isSafeInteger(cents) || cents <= 0) return null;
  if (payPalUsesWholeUnits(currency)) return cents % 100 === 0 ? String(cents / 100) : null;
  return (cents / 100).toFixed(2);
}

export async function createPayPalOrder(
  config: PayPalConfig,
  order: {
    amount: string;
    currencyCode: string;
    merchantId: string;
    invoiceNumber: string;
    method: PayPalCheckoutMethod;
  },
) {
  return payPalRequest(config, "/v2/checkout/orders", payPalOrderSchema, {
    merchantId: order.merchantId,
    requestId: randomUUID(),
    body: {
      intent: "CAPTURE",
      purchase_units: [
        {
          description: `Parcelis invoice ${order.invoiceNumber}`,
          payee: { merchant_id: order.merchantId },
          amount: { currency_code: order.currencyCode, value: order.amount },
        },
      ],
      payment_source:
        order.method === "card"
          ? { card: { attributes: { verification: { method: "SCA_WHEN_REQUIRED" } } } }
          : {
              [order.method === "venmo" ? "venmo" : "paypal"]: {
                experience_context: { shipping_preference: "NO_SHIPPING", user_action: "PAY_NOW" },
              },
            },
    },
  });
}

export async function getClientToken(config: PayPalConfig) {
  const result = await payPalRequest(config, "/v1/identity/generate-token", z.object({ client_token: z.string() }), {
    body: {},
  });
  return result.client_token;
}

export const webhookSchema = z
  .object({
    id: z.string(),
    event_type: z.string(),
    resource: z.object({ id: z.string().optional() }).passthrough(),
  })
  .passthrough();
export type PayPalWebhook = z.infer<typeof webhookSchema>;

export async function verifyWebhook(config: PayPalConfig, headers: Headers, event: unknown) {
  const transmission_id = headers.get("paypal-transmission-id");
  const transmission_time = headers.get("paypal-transmission-time");
  const transmission_sig = headers.get("paypal-transmission-sig");
  const cert_url = headers.get("paypal-cert-url");
  const auth_algo = headers.get("paypal-auth-algo");
  if (!transmission_id || !transmission_time || !transmission_sig || !cert_url || !auth_algo) return false;
  const result = await payPalRequest(
    config,
    "/v1/notifications/verify-webhook-signature",
    z.object({
      verification_status: z.string(),
    }),
    {
      body: {
        transmission_id,
        transmission_time,
        transmission_sig,
        cert_url,
        auth_algo,
        webhook_id: config.webhookId,
        webhook_event: event,
      },
    },
  );
  return result.verification_status === "SUCCESS";
}
