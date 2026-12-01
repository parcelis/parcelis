import { createHmac } from "node:crypto";
import type { LookupAddress } from "node:dns";
import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { isIP } from "node:net";
import {
  claimWebhookAttempt,
  finishWebhookAttempt,
  getWebhookAttemptEndpoint,
  getWebhookHostname,
  isPublicWebhookAddress,
  openWebhookDestination,
  openWebhookSigningSecret,
  type PrismaClient,
  type WebhookAttemptResult,
} from "@parcelis/db";
import { getWebhookJobId, webhookDeliveryJobSchema } from "@parcelis/jobs";
import { maintenanceTicketCreatedWebhookSchema } from "@parcelis/schemas";
import { UnrecoverableError, type Job } from "bullmq";

const timeoutMs = 5_000;

// Signs the body of a webhook request using the provided secret and timestamp.
export function signWebhookBody(secret: string, timestamp: string, body: string) {
  return `v1=${createHmac("sha256", secret).update(`${timestamp}.`).update(body).digest("hex")}`;
}
// Resolves the IP address of a webhook hostname and ensures it is publicly accessible.
export async function resolveWebhookAddress(
  hostname: string,
  signal: AbortSignal,
  resolve: (hostname: string, options: { all: true }) => Promise<LookupAddress[]> = lookup,
) {
  const family = isIP(hostname);
  if (family) return isPublicWebhookAddress(hostname) ? { address: hostname, family } : null;

  signal.throwIfAborted();
  let onAbort: () => void = () => {};
  try {
    const addresses = await Promise.race([
      resolve(hostname, { all: true }),
      new Promise<never>((_, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener("abort", onAbort, { once: true });
      }),
    ]);
    if (!addresses.length || addresses.some(({ address }) => !isPublicWebhookAddress(address))) return null;
    return addresses[0] ?? null;
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

// Posts a webhook request to the specified destination using the pinned IP address and provided headers and body.
function postWebhook(
  destination: URL,
  pinned: LookupAddress,
  headers: Record<string, string | number>,
  body: string,
  signal: AbortSignal,
) {
  return new Promise<number>((resolve, reject) => {
    const req = request(
      destination,
      {
        agent: false,
        method: "POST",
        family: pinned.family,
        lookup: (_hostname, _options, callback) => callback(null, pinned.address, pinned.family),
        headers,
        signal,
        rejectUnauthorized: true,
      },
      (response) => {
        resolve(response.statusCode ?? 0);
        response.destroy();
      },
    );
    req.once("error", reject);
    req.end(body);
  });
}

export function classifyWebhookResponse(httpStatus: number): WebhookAttemptResult {
  if (httpStatus >= 200 && httpStatus < 300) return { outcome: "sent", httpStatus };
  return {
    outcome: httpStatus === 429 || (httpStatus >= 500 && httpStatus < 600) ? "retry" : "failed",
    error: "http_error",
    httpStatus,
  };
}

type Attempt = NonNullable<Awaited<ReturnType<typeof claimWebhookAttempt>>>["attempt"];

async function sendWebhookAttempt(
  prisma: PrismaClient,
  attempt: Attempt,
  resolveAddress: typeof resolveWebhookAddress,
  post: typeof postWebhook,
): Promise<WebhookAttemptResult> {
  const leaseRemaining = (attempt.lockedUntil?.getTime() ?? 0) - Date.now();
  if (leaseRemaining <= 0) return { outcome: "retry", error: "interrupted" };
  const signal = AbortSignal.timeout(Math.min(timeoutMs, leaseRemaining));

  const endpoint = await getWebhookAttemptEndpoint(prisma, attempt);
  if (!endpoint) return { outcome: "canceled", error: "endpoint_unavailable" };

  const { delivery } = attempt;
  const event = maintenanceTicketCreatedWebhookSchema.safeParse({
    id: delivery.id,
    type: delivery.eventType,
    version: delivery.schemaVersion,
    occurredAt: delivery.occurredAt.toISOString(),
    test: delivery.kind === "test",
    data: delivery.snapshot,
  });
  if (!event.success) return { outcome: "failed", error: "invalid_configuration" };

  let destination: URL;
  try {
    destination = openWebhookDestination(endpoint);
  } catch {
    return { outcome: "failed", error: "invalid_configuration" };
  }

  let pinned: Awaited<ReturnType<typeof resolveAddress>>;
  try {
    pinned = await resolveAddress(getWebhookHostname(destination), signal);
  } catch {
    return { outcome: "retry", error: signal.aborted ? "timeout" : "network_error" };
  }
  if (!pinned) return { outcome: "failed", error: "invalid_destination" };

  const current = await getWebhookAttemptEndpoint(prisma, attempt);
  if (!current) return { outcome: "canceled", error: "endpoint_unavailable" };

  let secret: string | null;
  try {
    secret = openWebhookSigningSecret(current);
  } catch {
    return { outcome: "failed", error: "invalid_configuration" };
  }

  const body = JSON.stringify(event.data);
  const headers: Record<string, string | number> = {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(body),
  };
  if (secret !== null) {
    const timestamp = String(Math.floor(Date.now() / 1_000));
    headers["X-Parcelis-Webhook-Timestamp"] = timestamp;
    headers["X-Parcelis-Webhook-Signature"] = signWebhookBody(secret, timestamp, body);
  }
  try {
    signal.throwIfAborted();
    const httpStatus = await post(destination, pinned, headers, body, signal);
    return classifyWebhookResponse(httpStatus);
  } catch {
    return { outcome: "retry", error: signal.aborted ? "timeout" : "network_error" };
  }
}

export async function processQueuedWebhook(
  prisma: PrismaClient,
  job: Pick<Job, "data" | "id">,
  { resolveAddress = resolveWebhookAddress, post = postWebhook } = {},
) {
  const reference = webhookDeliveryJobSchema.safeParse(job.data);
  if (!reference.success || job.id !== getWebhookJobId(reference.data.attemptId)) {
    throw new UnrecoverableError("Invalid webhook delivery reference.");
  }

  try {
    const claim = await claimWebhookAttempt(prisma, reference.data);
    if (!claim) return;
    const result = claim.interrupted
      ? ({ outcome: "retry", error: "interrupted" } as const)
      : await sendWebhookAttempt(prisma, claim.attempt, resolveAddress, post);
    await finishWebhookAttempt(prisma, claim.attempt, result);
  } catch {
    throw new Error("Webhook delivery could not be processed.");
  }
}
