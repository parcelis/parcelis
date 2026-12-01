import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { BlockList, isIP } from "node:net";
import { webhookEventTypeSchema, webhookSigningSecretSchema, type WebhookEventType } from "@parcelis/schemas";
import { Prisma, type PrismaClient, type WebhookEndpoint } from "@prisma/client";

// Block lists for non-public IP addresses to prevent webhooks from targeting internal networks.
const blockedIPv4 = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  blockedIPv4.addSubnet(network, prefix, "ipv4");
}

// Global IPv6 block list for non-public IP addresses.
const globalIPv6 = new BlockList();
globalIPv6.addSubnet("2000::", 3, "ipv6");
const blockedIPv6 = new BlockList();
for (const [network, prefix] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const) {
  blockedIPv6.addSubnet(network, prefix, "ipv6");
}

// Determines if a given webhook address is publicly accessible.
export function isPublicWebhookAddress(address: string) {
  if (address.includes("%")) return false;

  // Reject link-local addresses and addresses with zone identifiers.
  const family = isIP(address);
  if (family === 4) return !blockedIPv4.check(address, "ipv4");

  return family === 6 && globalIPv6.check(address, "ipv6") && !blockedIPv6.check(address, "ipv6");
}

// Extracts the hostname from a webhook destination URL, removing brackets and trailing dots.
export function getWebhookHostname(destination: URL) {
  return destination.hostname.replace(/^\[|\]$|\.$/g, "");
}

export function parseWebhookDestination(value: string) {
  try {
    const destination = new URL(value);
    const hostname = getWebhookHostname(destination);
    const allowedHost = isIP(hostname)
      ? isPublicWebhookAddress(hostname)
      : hostname.includes(".") &&
        !/(?:^|\.)(?:localhost|local|internal|test|example|invalid|home\.arpa)$/.test(hostname);

    if (
      destination.protocol !== "https:" ||
      destination.username ||
      destination.password ||
      destination.hash ||
      value.includes("#") ||
      value.length > 2048 ||
      !allowedHost
    ) {
      throw new Error();
    }

    return destination;
  } catch {
    throw new Error("A public HTTPS webhook destination is required.");
  }
}

type EndpointIdentity = Pick<WebhookEndpoint, "id" | "organizationId">;
type ProtectedField = "destination" | "secret";

export class WebhookEncryptionConfigurationError extends Error {}

function getWebhookEncryptionKey() {
  const key = Buffer.from(process.env.WEBHOOK_ENDPOINT_ENCRYPTION_KEY ?? "", "base64");
  if (key.length !== 32) {
    throw new WebhookEncryptionConfigurationError(
      "WEBHOOK_ENDPOINT_ENCRYPTION_KEY must be a base64-encoded 32-byte key.",
    );
  }
  return key;
}

function fieldContext(endpoint: EndpointIdentity, field: ProtectedField) {
  return Buffer.from(`webhook:${endpoint.organizationId}:${endpoint.id}:${field}`);
}

function protectWebhookField(endpoint: EndpointIdentity, field: ProtectedField, value: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", getWebhookEncryptionKey(), iv);
  cipher.setAAD(fieldContext(endpoint, field));
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64");
}

function openWebhookField(endpoint: EndpointIdentity, field: ProtectedField, ciphertext: string) {
  try {
    const encrypted = Buffer.from(ciphertext, "base64");
    const decipher = createDecipheriv("aes-256-gcm", getWebhookEncryptionKey(), encrypted.subarray(0, 12));
    decipher.setAAD(fieldContext(endpoint, field));
    decipher.setAuthTag(encrypted.subarray(12, 28));
    return Buffer.concat([decipher.update(encrypted.subarray(28)), decipher.final()]).toString("utf8");
  } catch {
    throw new Error("Webhook settings could not be decrypted.");
  }
}

export function openWebhookDestination(endpoint: WebhookEndpoint) {
  return parseWebhookDestination(openWebhookField(endpoint, "destination", endpoint.destinationCipher));
}

export function openWebhookSigningSecret(endpoint: WebhookEndpoint) {
  return endpoint.secretCipher === null ? null : openWebhookField(endpoint, "secret", endpoint.secretCipher);
}

export class WebhookEndpointChangedError extends Error {}

function matchesWebhookDestination(endpoint: WebhookEndpoint, destination: URL) {
  try {
    return openWebhookDestination(endpoint).href === destination.href;
  } catch {
    return false;
  }
}

export async function configureWebhookEndpoint(
  prisma: PrismaClient,
  input: {
    organizationId: number;
    expectedEndpointId?: string | null;
    destination?: string;
    signingSecret?: string;
    eventTypes?: WebhookEventType[];
    enabled?: boolean;
  },
) {
  const { organizationId, signingSecret, enabled } = input;
  const destination = input.destination === undefined ? undefined : parseWebhookDestination(input.destination);
  const eventTypes = input.eventTypes?.map((type) => webhookEventTypeSchema.parse(type));
  if (signingSecret !== undefined && !webhookSigningSecretSchema.safeParse(signingSecret).success) {
    throw new Error("Webhook signing secrets must contain at least 16 characters and at most 512 bytes.");
  }

  return prisma.$transaction(
    async (tx) => {
      const current = await tx.webhookEndpoint.findUnique({ where: { organizationId } });
      if (input.expectedEndpointId !== undefined && (current?.id ?? null) !== input.expectedEndpointId) {
        throw new WebhookEndpointChangedError();
      }
      const select = { id: true, enabled: true, eventTypes: true } as const;

      if (!current) {
        if (!destination || !eventTypes || eventTypes.length === 0) {
          throw new Error("A webhook destination and event subscription are required.");
        }
        const endpoint = { id: randomUUID(), organizationId };
        return tx.webhookEndpoint.create({
          data: {
            ...endpoint,
            destinationCipher: protectWebhookField(endpoint, "destination", destination.href),
            secretCipher: signingSecret === undefined ? null : protectWebhookField(endpoint, "secret", signingSecret),
            eventTypes: [...new Set(eventTypes)],
            enabled: enabled ?? false,
          },
          select,
        });
      }

      const destinationChanged = destination && !matchesWebhookDestination(current, destination);
      const paused = current.enabled && enabled === false;
      const subscriptionRemoved =
        eventTypes && current.eventTypes.some((type) => !eventTypes.some((event) => event === type));
      return tx.webhookEndpoint.update({
        where: { id: current.id, organizationId },
        data: {
          ...(destinationChanged
            ? {
                destinationCipher: protectWebhookField(current, "destination", destination.href),
                destinationId: randomUUID(),
              }
            : {}),
          ...(destinationChanged || paused || subscriptionRemoved ? { dispatchVersion: randomUUID() } : {}),
          ...(signingSecret !== undefined
            ? { secretCipher: protectWebhookField(current, "secret", signingSecret) }
            : {}),
          ...(eventTypes ? { eventTypes: [...new Set(eventTypes)] } : {}),
          enabled,
        },
        select,
      });
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
}
