import { randomUUID } from "node:crypto";
import {
  maintenanceTicketCreatedWebhookSchema,
  maintenanceTicketCreatedWebhookType,
  webhookDeliveryOutboxType,
  webhookDeliveryVersion,
  type MaintenanceTicketCreatedWebhook,
} from "@parcelis/schemas";
import type { Prisma, PrismaClient, WebhookAttempt, WebhookAttemptError, WebhookDelivery } from "@prisma/client";
import { recordOutboxEvent } from "./outbox.ts";

const maxRunAttempts = 5;
const attemptLeaseMs = 30_000;

type TicketSnapshot = MaintenanceTicketCreatedWebhook["data"];

function subscribedEndpointWhere(
  organizationId: number,
  eventType: string,
  identity?: Partial<Pick<WebhookDelivery, "endpointId" | "destinationId">> & { dispatchVersion?: string },
): Prisma.WebhookEndpointWhereInput {
  return {
    organizationId,
    enabled: true,
    eventTypes: { has: eventType },
    id: identity?.endpointId,
    destinationId: identity?.destinationId,
    dispatchVersion: identity?.dispatchVersion,
  };
}

const endpointIdentity = { id: true, destinationId: true, dispatchVersion: true } as const;

async function queueWebhookAttempt(
  tx: Prisma.TransactionClient,
  delivery: WebhookDelivery,
  input: { dispatchVersion: string; number: number; runNumber: number; availableAt?: Date },
) {
  const id = randomUUID();
  const outbox = await recordOutboxEvent(tx, {
    organizationId: delivery.organizationId,
    eventType: webhookDeliveryOutboxType,
    schemaVersion: webhookDeliveryVersion,
    payload: { organizationId: delivery.organizationId, attemptId: id },
    idempotencyKey: `webhook:${id}`,
    availableAt: input.availableAt,
  });
  await tx.webhookAttempt.create({
    data: {
      id,
      organizationId: delivery.organizationId,
      deliveryId: delivery.id,
      outboxEventId: outbox.id,
      dispatchVersion: input.dispatchVersion,
      number: input.number,
      runNumber: input.runNumber,
    },
  });
}

async function queueMaintenanceTicketWebhook(
  tx: Prisma.TransactionClient,
  organizationId: number,
  kind: "production" | "test",
  snapshot: TicketSnapshot,
  endpointId?: string,
) {
  const endpoint = await tx.webhookEndpoint.findFirst({
    where: subscribedEndpointWhere(organizationId, maintenanceTicketCreatedWebhookType, { endpointId }),
    select: endpointIdentity,
  });
  if (!endpoint) return null;

  const event = maintenanceTicketCreatedWebhookSchema.parse({
    id: randomUUID(),
    type: maintenanceTicketCreatedWebhookType,
    version: 1,
    occurredAt: snapshot.createdAt,
    test: kind === "test",
    data: snapshot,
  });
  const delivery = await tx.webhookDelivery.create({
    data: {
      id: event.id,
      organizationId,
      endpointId: endpoint.id,
      destinationId: endpoint.destinationId,
      eventType: event.type,
      schemaVersion: event.version,
      occurredAt: new Date(event.occurredAt),
      snapshot: event.data,
      kind,
    },
  });
  await queueWebhookAttempt(tx, delivery, { dispatchVersion: endpoint.dispatchVersion, number: 1, runNumber: 1 });
  return { id: delivery.id, status: delivery.status };
}

export function queueMaintenanceTicketCreatedWebhook(
  tx: Prisma.TransactionClient,
  organizationId: number,
  snapshot: TicketSnapshot,
) {
  return queueMaintenanceTicketWebhook(tx, organizationId, "production", snapshot);
}

export function queueMaintenanceTicketWebhookTest(prisma: PrismaClient, organizationId: number, endpointId?: string) {
  return prisma.$transaction((tx) =>
    queueMaintenanceTicketWebhook(
      tx,
      organizationId,
      "test",
      {
        id: 1,
        ticketNumber: 1001,
        title: "Example maintenance ticket",
        propertyId: 1,
        unitIds: [1],
        categoryId: null,
        priority: "medium",
        status: "new",
        createdAt: new Date().toISOString(),
      },
      endpointId,
    ),
  );
}

export async function resendFailedWebhookDelivery(
  prisma: PrismaClient,
  input: { organizationId: number; deliveryId: string; endpointId?: string },
) {
  const { organizationId, deliveryId, endpointId } = input;
  return prisma.$transaction(async (tx) => {
    const delivery = await tx.webhookDelivery.findFirst({
      where: { id: deliveryId, organizationId, endpointId, status: "failed" },
    });
    if (!delivery) return false;

    const endpoint = await tx.webhookEndpoint.findFirst({
      where: subscribedEndpointWhere(organizationId, delivery.eventType, delivery),
      select: endpointIdentity,
    });
    if (!endpoint) return false;

    const updated = await tx.webhookDelivery.updateMany({
      where: { id: deliveryId, organizationId, status: "failed" },
      data: { status: "queued" },
    });
    if (!updated.count) return false;

    const last = await tx.webhookAttempt.findFirstOrThrow({
      where: { deliveryId, organizationId },
      orderBy: { number: "desc" },
      select: { number: true },
    });
    await queueWebhookAttempt(tx, delivery, {
      dispatchVersion: endpoint.dispatchVersion,
      number: last.number + 1,
      runNumber: 1,
    });
    return true;
  });
}

export function getWebhookAttemptEndpoint(
  prisma: PrismaClient,
  attempt: WebhookAttempt & { delivery: WebhookDelivery },
) {
  return prisma.webhookEndpoint.findFirst({
    where: subscribedEndpointWhere(attempt.organizationId, attempt.delivery.eventType, {
      endpointId: attempt.delivery.endpointId,
      destinationId: attempt.delivery.destinationId,
      dispatchVersion: attempt.dispatchVersion,
    }),
  });
}

export async function claimWebhookAttempt(
  prisma: PrismaClient,
  reference: { organizationId: number; attemptId: string; outboxEventId: number },
  now = new Date(),
) {
  const identity = {
    id: reference.attemptId,
    organizationId: reference.organizationId,
    outboxEventId: reference.outboxEventId,
  };
  const claimToken = randomUUID();

  const updated = await prisma.webhookAttempt.updateMany({
    where: {
      ...identity,
      status: "queued",
      delivery: { status: "queued" },
      outboxEvent: { availableAt: { lte: now } },
    },
    data: { status: "sending", claimToken, startedAt: now, lockedUntil: new Date(now.getTime() + attemptLeaseMs) },
  });

  if (updated.count) {
    const attempt = await prisma.webhookAttempt.findFirst({
      where: { ...identity, claimToken },
      include: { delivery: true },
    });
    return attempt && { attempt, interrupted: false };
  }

  const interrupted = await prisma.webhookAttempt.findFirst({
    where: { ...identity, status: "sending", lockedUntil: { lte: now }, delivery: { status: "queued" } },
    include: { delivery: true },
  });
  return interrupted && { attempt: interrupted, interrupted: true };
}

export type WebhookAttemptResult =
  | { outcome: "sent"; httpStatus: number }
  | { outcome: "canceled" | "failed" | "retry"; error: WebhookAttemptError; httpStatus?: number };

export async function finishWebhookAttempt(
  prisma: PrismaClient,
  attempt: WebhookAttempt & { delivery: WebhookDelivery },
  result: WebhookAttemptResult,
  now = new Date(),
) {
  if (!attempt.claimToken || !attempt.startedAt) return;
  const durationMs = Math.min(2_147_483_647, Math.max(0, now.getTime() - attempt.startedAt.getTime()));
  const retry = result.outcome === "retry" && attempt.runNumber < maxRunAttempts;
  const status = result.outcome === "retry" ? (retry ? "retrying" : "failed") : result.outcome;

  await prisma.$transaction(async (tx) => {
    const updated = await tx.webhookAttempt.updateMany({
      where: {
        id: attempt.id,
        organizationId: attempt.organizationId,
        status: "sending",
        claimToken: attempt.claimToken,
      },
      data: {
        status,
        finishedAt: now,
        durationMs,
        httpStatus: result.httpStatus,
        error: result.outcome === "sent" ? null : result.error,
        lockedUntil: null,
        claimToken: null,
      },
    });
    if (!updated.count) return;

    if (status === "retrying") {
      await queueWebhookAttempt(tx, attempt.delivery, {
        dispatchVersion: attempt.dispatchVersion,
        number: attempt.number + 1,
        runNumber: attempt.runNumber + 1,
        availableAt: new Date(now.getTime() + 5_000 * 3 ** (attempt.runNumber - 1)),
      });
    } else {
      await tx.webhookDelivery.update({
        where: { id: attempt.deliveryId, organizationId: attempt.organizationId },
        data: { status },
      });
    }
  });
}
