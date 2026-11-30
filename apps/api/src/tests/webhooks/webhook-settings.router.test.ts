import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { openWebhookSigningSecret, type Prisma } from "@parcelis/db";
import { maintenanceTicketCreatedWebhookType as eventType } from "@parcelis/schemas";
import type { Context } from "../../router/context";
import { webhookSettingsRouter } from "../../router/webhook-settings.router";

const settings = {
  destination: "https://receiver.parcelis.dev/private-hook?token=private-token",
  signingSecret: "initial signing secret",
  enabled: true,
  eventType,
} as const;
const createdAt = new Date("2026-11-28T12:00:00Z");

function caller(organization: Context["organization"], prisma: object = {}) {
  return webhookSettingsRouter.createCaller({
    organization,
    prisma,
    session: { user: { id: 1 } },
  } as unknown as Context);
}

function organization(role: string, organizationId = 7) {
  return { role, organizationId } as Context["organization"];
}

test("every webhook operation requires an organization owner or administrator", async () => {
  for (const scope of [organization("member"), null]) {
    const webhooks = caller(scope);
    const endpointId = randomUUID();
    await assert.rejects(webhooks.get(), { code: "FORBIDDEN" });
    await assert.rejects(webhooks.destination({ endpointId }), { code: "FORBIDDEN" });
    await assert.rejects(webhooks.deliveryResults({ endpointId }), { code: "FORBIDDEN" });
    await assert.rejects(webhooks.history({ endpointId }), { code: "FORBIDDEN" });
    await assert.rejects(webhooks.attempt({ endpointId, attemptId: randomUUID() }), { code: "FORBIDDEN" });
    await assert.rejects(webhooks.resend({ endpointId, deliveryId: randomUUID() }), { code: "FORBIDDEN" });
    await assert.rejects(webhooks.create(settings), { code: "FORBIDDEN" });
    await assert.rejects(webhooks.update({ endpointId, enabled: false }), { code: "FORBIDDEN" });
    await assert.rejects(webhooks.sendTest({ endpointId }), { code: "FORBIDDEN" });
    await assert.rejects(webhooks.delete({ endpointId }), { code: "FORBIDDEN" });
  }
});

test("attempt history is scoped, filtered, paginated, and redacted", async (t) => {
  const endpointId = randomUUID();
  const destinationId = randomUUID();
  const deliveryId = randomUUID();
  const now = new Date("2026-11-30T12:00:00Z");
  t.mock.timers.enable({ apis: ["Date"], now });
  const entries = Array.from({ length: 26 }, () => ({ id: randomUUID(), createdAt: now }));
  const endpoint = { id: endpointId, destinationId, enabled: true, eventTypes: [eventType] };
  const delivery = { id: deliveryId, kind: "production", eventType, destinationId, status: "failed" };
  const attempt = {
    ...entries[0],
    status: "failed",
    number: 1,
    startedAt: now,
    finishedAt: now,
    durationMs: 12,
    error: "http_error",
    httpStatus: 500,
    delivery,
  };
  const sample = {
    schemaVersion: 1,
    occurredAt: now,
    snapshot: {
      id: 1,
      ticketNumber: 1001,
      title: "Example maintenance ticket",
      propertyId: 1,
      unitIds: [1],
      categoryId: null,
      priority: "medium",
      status: "new",
      createdAt: now.toISOString(),
    },
  };
  const sampleQuery = t.mock.fn(async ({ where }: Prisma.WebhookDeliveryFindFirstArgs) => {
    assert.deepEqual(where, { id: deliveryId, endpointId, organizationId: 7, kind: "test" });
    return sample;
  });
  const findMany = t.mock.fn(async ({ select }: Prisma.WebhookAttemptFindManyArgs) => {
    assert.equal(
      select?.delivery && typeof select.delivery === "object" && select.delivery.select?.snapshot,
      undefined,
    );
    return entries;
  });
  const database = {
    webhookEndpoint: {
      findUnique: async ({ where }: Prisma.WebhookEndpointFindUniqueArgs) =>
        where.organizationId === 7 && where.id === endpointId ? endpoint : null,
    },
    webhookAttempt: {
      findMany,
      findFirst: async ({ where }: Prisma.WebhookAttemptFindFirstArgs) => {
        assert.deepEqual(where, { id: attempt.id, organizationId: 7, delivery: { endpointId } });
        return attempt;
      },
    },
    webhookDelivery: { findFirst: sampleQuery },
  };
  const owner = caller(organization("owner"), database);
  const other = caller(organization("owner", 8), database);
  const input = { endpointId, attemptId: attempt.id! };
  await assert.rejects(other.history({ endpointId }), { code: "NOT_FOUND" });
  await assert.rejects(other.attempt(input), { code: "NOT_FOUND" });
  assert.equal(findMany.mock.callCount(), 0);
  const cursor = { createdAt: now.toISOString(), id: randomUUID() };
  const first = await owner.history({ endpointId, cursor, search: "ABC", eventType, outcome: "failed" });
  const [query] = findMany.mock.calls[0]!.arguments;
  assert.equal(query.take, 26);
  assert.deepEqual(query.where, {
    organizationId: 7,
    delivery: { endpointId, eventType },
    createdAt: { gte: new Date("2026-11-29T12:00:00Z") },
    status: { in: ["failed", "retrying"] },
    AND: [
      { OR: [{ id: { contains: "abc" } }, { deliveryId: { contains: "abc" } }] },
      { OR: [{ createdAt: { lt: now } }, { createdAt: now, id: { lt: cursor.id } }] },
    ],
  });
  assert.deepEqual(query.orderBy, [{ createdAt: "desc" }, { id: "desc" }]);
  assert.equal(first.items.length, 25);
  assert.deepEqual(first.nextCursor, { createdAt: now.toISOString(), id: entries[24]?.id });

  const production = await owner.attempt(input);
  assert.equal(production.sample, null);
  assert.equal(production.canResend, true);
  assert.equal(sampleQuery.mock.callCount(), 0);
  assert.deepEqual(production.delivery, { id: deliveryId, kind: "production", eventType });
  delivery.kind = "test";
  assert.deepEqual((await owner.attempt(input)).sample?.data, sample.snapshot);
  endpoint.enabled = false;
  assert.equal((await owner.attempt(input)).canResend, false);
  endpoint.enabled = true;
  endpoint.destinationId = randomUUID();
  assert.equal((await owner.attempt(input)).canResend, false);
});

test("saving an unsigned webhook explains a missing or invalid encryption key", async (t) => {
  const name = "WEBHOOK_ENDPOINT_ENCRYPTION_KEY";
  const previousKey = process.env[name];
  t.after(() => {
    if (previousKey === undefined) delete process.env[name];
    else process.env[name] = previousKey;
  });

  const tx = { webhookEndpoint: { findUnique: async () => null, create: t.mock.fn() } };
  const owner = caller(organization("owner"), {
    $transaction: async (write: (client: typeof tx) => Promise<unknown>) => write(tx),
  });
  const { signingSecret: _secret, ...unsigned } = settings;
  for (const key of ["", "invalid"]) {
    process.env[name] = key;
    await assert.rejects(owner.create(unsigned), {
      code: "PRECONDITION_FAILED",
      message: /Webhook encryption is unavailable.*WEBHOOK_ENDPOINT_ENCRYPTION_KEY/,
    });
  }
  assert.equal(tx.webhookEndpoint.create.mock.callCount(), 0);
});

test("owners and administrators manage one encrypted webhook and queue synthetic tests in their organization", async (t) => {
  const previousKey = process.env.WEBHOOK_ENDPOINT_ENCRYPTION_KEY;
  process.env.WEBHOOK_ENDPOINT_ENCRYPTION_KEY = Buffer.alloc(32, 8).toString("base64");
  t.after(() => {
    if (previousKey === undefined) delete process.env.WEBHOOK_ENDPOINT_ENCRYPTION_KEY;
    else process.env.WEBHOOK_ENDPOINT_ENCRYPTION_KEY = previousKey;
  });

  type StoredEndpoint = Parameters<typeof openWebhookSigningSecret>[0];
  let endpoint: StoredEndpoint | null = null;
  let queued: Prisma.WebhookDeliveryUncheckedCreateInput | undefined;
  let attempt: Prisma.WebhookAttemptUncheckedCreateInput | undefined;
  const productionResult = {
    status: "sent",
    createdAt,
    attempts: [{ status: "sent", httpStatus: 204, error: null, finishedAt: createdAt }],
  };
  let latestProduction: typeof productionResult | null = null;
  const database = {
    webhookEndpoint: {
      findUnique: async ({ where }: Prisma.WebhookEndpointFindUniqueArgs) =>
        endpoint &&
        endpoint.organizationId === where.organizationId &&
        (where.id === undefined || endpoint.id === where.id)
          ? endpoint
          : null,
      findFirst: async ({ where }: Prisma.WebhookEndpointFindFirstArgs) =>
        endpoint?.organizationId === where?.organizationId && endpoint?.id === where?.id && endpoint?.enabled
          ? endpoint
          : null,
      create: async ({ data }: { data: StoredEndpoint }) => {
        endpoint = { ...data, createdAt, destinationId: randomUUID(), dispatchVersion: randomUUID() };
        return endpoint;
      },
      update: async ({
        where,
        data,
      }: {
        where: Prisma.WebhookEndpointWhereUniqueInput;
        data: Partial<StoredEndpoint>;
      }) => {
        assert.ok(endpoint);
        assert.equal(where.id, endpoint.id);
        assert.equal(where.organizationId, endpoint.organizationId);
        endpoint = {
          ...endpoint,
          ...Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined)),
        };
        return endpoint;
      },
      deleteMany: async ({ where }: Prisma.WebhookEndpointDeleteManyArgs) => {
        if (endpoint?.organizationId !== where?.organizationId || endpoint?.id !== where?.id) return { count: 0 };
        endpoint = null;
        return { count: 1 };
      },
    },
    webhookDelivery: {
      findFirst: async ({ where, orderBy, select }: Prisma.WebhookDeliveryFindFirstArgs) => {
        assert.equal(where?.organizationId, 7);
        assert.equal(where?.endpointId, endpoint?.id);
        assert.equal(where?.destinationId, endpoint?.destinationId);
        assert.equal(where?.createdAt, undefined);
        assert.deepEqual(orderBy, [{ createdAt: "desc" }, { id: "desc" }]);
        assert.equal(select?.snapshot, undefined);
        if (where?.kind === "production") return latestProduction;
        assert.equal(where?.kind, "test");
        return queued ? { status: "queued", createdAt, attempts: [] } : null;
      },
      create: async ({ data }: { data: Prisma.WebhookDeliveryUncheckedCreateInput }) => {
        queued = data;
        return { ...data, status: "queued" };
      },
    },
    outboxEvent: {
      createMany: async () => ({ count: 1 }),
      findUniqueOrThrow: async ({
        where,
      }: {
        where: { organizationId_idempotencyKey: { organizationId: number; idempotencyKey: string } };
      }) => {
        const { organizationId, idempotencyKey } = where.organizationId_idempotencyKey;
        return {
          id: 17,
          eventType: "webhook.deliver",
          schemaVersion: 1,
          payload: { organizationId, attemptId: idempotencyKey.split(":")[1] },
        };
      },
    },
    webhookAttempt: {
      create: async ({ data }: { data: Prisma.WebhookAttemptUncheckedCreateInput }) => {
        attempt = data;
      },
    },
  };
  const prisma = {
    ...database,
    $transaction: async (write: (tx: typeof database) => Promise<unknown>) => write(database),
  };
  const owner = caller(organization("owner"), prisma);
  const admin = caller(organization("administrator"), prisma);
  const other = caller(organization("owner", 8), prisma);

  assert.equal(await owner.get(), null);
  await assert.rejects(owner.create({ ...settings, destination: "http://receiver.parcelis.dev" }), {
    code: "BAD_REQUEST",
  });
  await assert.rejects(owner.create({ ...settings, signingSecret: "short" }), { code: "BAD_REQUEST" });
  await owner.create({ destination: settings.destination, eventType, enabled: true });
  const unsigned = await database.webhookEndpoint.findUnique({ where: { organizationId: 7 } });
  assert.ok(unsigned);
  assert.equal(openWebhookSigningSecret(unsigned), null);
  await assert.rejects(admin.create(settings), { code: "CONFLICT" });
  const configured = await admin.get();
  assert.ok(configured);
  const { id: endpointId } = configured;
  assert.equal(configured.maskedDestination, "https://receiver.parcelis.dev/••••");
  assert.equal(JSON.stringify(configured).includes("private-token"), false);
  assert.deepEqual(await admin.destination({ endpointId }), { destination: settings.destination });
  assert.equal(configured.createdAt, createdAt);
  assert.deepEqual(configured.eventTypes, [eventType]);
  assert.equal(configured.enabled, true);
  assert.equal(await other.get(), null);
  await assert.rejects(other.destination({ endpointId }), { code: "NOT_FOUND" });
  await assert.rejects(admin.destination({ endpointId: randomUUID() }), { code: "NOT_FOUND" });
  await assert.rejects(other.deliveryResults({ endpointId }), { code: "NOT_FOUND" });
  await assert.rejects(admin.deliveryResults({ endpointId: randomUUID() }), { code: "NOT_FOUND" });
  assert.deepEqual(await admin.deliveryResults({ endpointId }), { latestProduction: null, latestTest: null });
  await assert.rejects(other.update({ endpointId, enabled: false }), { code: "CONFLICT" });
  await assert.rejects(other.sendTest({ endpointId }), { code: "PRECONDITION_FAILED" });
  await assert.rejects(other.delete({ endpointId }), { code: "NOT_FOUND" });

  const rotated = "rotated signing secret";
  await admin.update({ endpointId, enabled: false, signingSecret: rotated });
  const stored = await database.webhookEndpoint.findUnique({ where: { organizationId: 7 } });
  assert.ok(stored);
  assert.equal(openWebhookSigningSecret(stored), rotated);
  const destinationCipher = stored.destinationCipher;
  stored.destinationCipher = "unreadable";
  assert.deepEqual(await admin.destination({ endpointId }), { destination: null });
  stored.destinationCipher = destinationCipher;
  assert.equal(JSON.stringify(await admin.get()).includes(rotated), false);
  await assert.rejects(admin.sendTest({ endpointId }), { code: "PRECONDITION_FAILED" });
  await owner.update({ endpointId, enabled: true });
  const updated = await database.webhookEndpoint.findUnique({ where: { organizationId: 7 } });
  assert.ok(updated);
  assert.equal(openWebhookSigningSecret(updated), rotated);
  await admin.sendTest({ endpointId });
  assert.equal(queued?.kind, "test");
  assert.equal(queued?.organizationId, 7);
  assert.equal(queued?.eventType, eventType);
  assert.match(JSON.stringify(queued?.snapshot), /Example maintenance ticket/);
  assert.equal(attempt?.deliveryId, queued?.id);
  assert.equal(attempt?.outboxEventId, 17);
  latestProduction = productionResult;
  assert.deepEqual(await owner.deliveryResults({ endpointId }), {
    latestProduction: productionResult,
    latestTest: { status: "queued", createdAt, attempts: [] },
  });

  await admin.delete({ endpointId });
  assert.equal(await admin.get(), null);
  await assert.rejects(owner.update({ endpointId, enabled: true }), { code: "CONFLICT" });
});
