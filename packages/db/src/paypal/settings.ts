import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { OrganizationPayPalSettings, PrismaClient } from "@prisma/client";

type PayPalSettingsStore = Pick<PrismaClient, "organizationPayPalSettings">;
type SavedPayPalSettings = Pick<
  OrganizationPayPalSettings,
  | "environment"
  | "clientId"
  | "partnerMerchantId"
  | "partnerAttributionId"
  | "webhookId"
  | "cardsEnabled"
  | "payPalEnabled"
  | "venmoEnabled"
  | "creditEnabled"
  | "tokenizeEnabled"
>;

const override = (name: string) => process.env[name]?.trim() || undefined;

export class PayPalConfigurationError extends Error {}

function getPayPalCredentialOverride() {
  const clientId = override("PAYPAL_CLIENT_ID");
  const secret = override("PAYPAL_CLIENT_SECRET");
  if (!clientId && !secret) return null;
  if (!clientId || !secret) {
    throw new PayPalConfigurationError("Set PAYPAL_CLIENT_ID and PAYPAL_CLIENT_SECRET together.");
  }
  return { clientId, secret };
}

function encryptionKey() {
  const key = Buffer.from(process.env.PAYPAL_SETTINGS_ENCRYPTION_KEY ?? "", "base64");
  if (key.length !== 32) throw new Error("PAYPAL_SETTINGS_ENCRYPTION_KEY must be a base64-encoded 32-byte key.");
  return key;
}

function secretContext(organizationId: number) {
  return Buffer.from(`paypal:${organizationId}:client-secret`);
}

export function encryptPayPalSecret(organizationId: number, secret: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  cipher.setAAD(secretContext(organizationId));
  const ciphertext = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64");
}

function decryptPayPalSecret(organizationId: number, secretCipher: string) {
  const data = Buffer.from(secretCipher, "base64");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), data.subarray(0, 12));
  decipher.setAAD(secretContext(organizationId));
  decipher.setAuthTag(data.subarray(12, 28));
  return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString("utf8");
}

export function resolvePayPalSettings(saved?: SavedPayPalSettings | null) {
  const cardsOverride = override("PAYPAL_ENABLE_CARDS");
  return {
    environment: override("PAYPAL_ENVIRONMENT") ?? saved?.environment,
    clientId: getPayPalCredentialOverride()?.clientId ?? saved?.clientId,
    partnerMerchantId: override("PAYPAL_PARTNER_MERCHANT_ID") ?? saved?.partnerMerchantId,
    partnerAttributionId: override("PAYPAL_PARTNER_ATTRIBUTION_ID") ?? saved?.partnerAttributionId,
    webhookId: override("PAYPAL_WEBHOOK_ID") ?? saved?.webhookId,
    cardsEnabled: cardsOverride ? cardsOverride === "true" : (saved?.cardsEnabled ?? false),
    payPalEnabled: saved?.payPalEnabled ?? true,
    venmoEnabled: saved?.venmoEnabled ?? true,
    creditEnabled: saved?.creditEnabled ?? true,
    tokenizeEnabled: false,
  };
}

export async function getOrganizationPayPalSettings(
  prisma: PayPalSettingsStore,
  organizationId: number,
): Promise<OrganizationPayPalSettings | null> {
  return prisma.organizationPayPalSettings.findUnique({ where: { organizationId } });
}

export function resolvePayPalCredentials(saved?: OrganizationPayPalSettings | null) {
  const credentials = getPayPalCredentialOverride();
  if (credentials) return credentials;
  if (!saved?.clientSecretCipher) return null;
  try {
    return { clientId: saved.clientId, secret: decryptPayPalSecret(saved.organizationId, saved.clientSecretCipher) };
  } catch {
    throw new PayPalConfigurationError(
      "The saved PayPal client secret could not be read. Check PAYPAL_SETTINGS_ENCRYPTION_KEY or save a replacement secret.",
    );
  }
}
