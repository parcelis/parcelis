import { payPalErrorResponse, payPalOrderSchema, payPalTokenResponse } from "@parcelis/schemas";
import type { OrganizationPayPalSettings } from "@prisma/client";
import { resolvePayPalCredentials, resolvePayPalSettings } from "./settings.ts";

export { centsFromPayPal } from "@parcelis/schemas";

export function getPayPalConnection(settings?: OrganizationPayPalSettings | null) {
  const { environment, partnerAttributionId: attributionId } = resolvePayPalSettings(settings);
  const credentials = resolvePayPalCredentials(settings);
  if (
    (environment !== "sandbox" && environment !== "live") ||
    !credentials?.clientId ||
    !credentials.secret ||
    !attributionId
  ) {
    return null;
  }
  return {
    environment,
    ...credentials,
    attributionId,
    api: environment === "live" ? "https://api-m.paypal.com" : "https://api-m.sandbox.paypal.com",
  };
}

export type PayPalConnection = NonNullable<ReturnType<typeof getPayPalConnection>>;

export class PayPalRequestError extends Error {
  readonly status: number;
  readonly issue?: string;

  constructor(status: number, issue?: string) {
    super("PayPal could not complete the request.");
    this.status = status;
    this.issue = issue;
  }
}

let tokenCache: { api: string; clientId: string; secret: string; token: string; expiresAt: number } | undefined;

async function getAccessToken(config: PayPalConnection) {
  if (
    tokenCache?.api === config.api &&
    tokenCache.clientId === config.clientId &&
    tokenCache.secret === config.secret &&
    tokenCache.expiresAt > Date.now()
  ) {
    return tokenCache.token;
  }

  const response = await fetch(`${config.api}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${config.clientId}:${config.secret}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
    signal: AbortSignal.timeout(10_000),
    cache: "no-store",
  });
  if (!response.ok) throw new PayPalRequestError(response.status);
  const token = payPalTokenResponse.parse(await response.json());
  tokenCache = {
    api: config.api,
    clientId: config.clientId,
    secret: config.secret,
    token: token.access_token,
    expiresAt: Date.now() + Math.max(0, token.expires_in - 60) * 1000,
  };
  return token.access_token;
}

export async function payPalRequest<T>(
  config: PayPalConnection,
  path: string,
  schema: { parse(value: unknown): T },
  options: { body?: object; merchantId?: string; requestId?: string; representation?: boolean } = {},
) {
  const headers = new Headers({
    Authorization: `Bearer ${await getAccessToken(config)}`,
    "PayPal-Partner-Attribution-Id": config.attributionId,
    Accept: "application/json",
  });
  if (options.body) headers.set("Content-Type", "application/json");
  if (options.requestId) headers.set("PayPal-Request-Id", options.requestId);
  if (options.representation) headers.set("Prefer", "return=representation");
  if (options.merchantId) {
    const header = Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url");
    const claim = Buffer.from(JSON.stringify({ iss: config.clientId, payer_id: options.merchantId })).toString(
      "base64url",
    );
    headers.set("PayPal-Auth-Assertion", `${header}.${claim}.`);
  }

  const response = await fetch(`${config.api}${path}`, {
    method: options.body ? "POST" : "GET",
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
    signal: AbortSignal.timeout(15_000),
    cache: "no-store",
  });
  const result: unknown = await response.json().catch(() => null);
  if (!response.ok)
    throw new PayPalRequestError(response.status, payPalErrorResponse.safeParse(result).data?.details?.[0]?.issue);
  return schema.parse(result);
}

export function getPayPalOrder(config: PayPalConnection, id: string, merchantId: string) {
  return payPalRequest(config, `/v2/checkout/orders/${encodeURIComponent(id)}`, payPalOrderSchema, { merchantId });
}

export function capturePayPalOrder(config: PayPalConnection, id: string, merchantId: string) {
  return payPalRequest(config, `/v2/checkout/orders/${encodeURIComponent(id)}/capture`, payPalOrderSchema, {
    merchantId,
    requestId: `capture-${id}`,
    body: {},
    representation: true,
  });
}
