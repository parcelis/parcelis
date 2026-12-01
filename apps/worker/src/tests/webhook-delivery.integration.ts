import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import test from "node:test";
import {
  claimAvailableOutboxEvents,
  claimWebhookAttempt,
  configureWebhookEndpoint,
  PrismaClient,
  PrismaPg,
  queueMaintenanceTicketCreatedWebhook,
  queueMaintenanceTicketWebhookTest,
  resendFailedWebhookDelivery,
} from "@parcelis/db";
import { getRedisConnectionOptions, getWebhookJobId, queueNames, webhookDeliveryJobName } from "@parcelis/jobs";
import { maintenanceTicketCreatedWebhookType, type MaintenanceTicketCreatedWebhook } from "@parcelis/schemas";
import { Queue, QueueEvents, Worker } from "bullmq";
import { createOutboxTestSchema, validateOutboxTestDatabaseUrl } from "../../../../scripts/outbox-test-database.mjs";
import { dispatchOutboxEvent, reconcileDispatchedWebhookJobs } from "../outbox-dispatcher.js";
import { processQueuedWebhook } from "../processors/webhook.processor.js";

const databaseUrl = process.env.OUTBOX_TEST_DATABASE_URL;
const redisUrl = process.env.OUTBOX_TEST_REDIS_URL;
if (databaseUrl) validateOutboxTestDatabaseUrl(databaseUrl, process.env.DATABASE_URL);

test(
  "webhook deliveries remain scoped, signed and recoverable through PostgreSQL and BullMQ",
  {
    skip: !databaseUrl || !redisUrl,
    timeout: 60_000,
  },
  async (t) => {
    const testId = randomUUID();
    const previousKey = process.env.WEBHOOK_ENDPOINT_ENCRYPTION_KEY;
    process.env.WEBHOOK_ENDPOINT_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
    t.after(() => {
      if (previousKey === undefined) delete process.env.WEBHOOK_ENDPOINT_ENCRYPTION_KEY;
      else process.env.WEBHOOK_ENDPOINT_ENCRYPTION_KEY = previousKey;
    });

    const admin = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl! }) });
    const isolated = await createOutboxTestSchema(admin, databaseUrl!).catch(async (error) => {
      await admin.$disconnect();
      throw error;
    });
    const prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: databaseUrl! }, { schema: isolated.schema }),
    });
    const queueOptions = {
      connection: getRedisConnectionOptions({ REDIS_URL: redisUrl }),
      prefix: `webhook-test-${testId}`,
    };
    const queue = new Queue(queueNames.webhooks, queueOptions);
    const queueEvents = new QueueEvents(queueNames.webhooks, queueOptions);
    const queues = new Map([[queue.name, queue]]);

    const originalSecret = "test-signing-secret-before-rotation";
    const rotatedSecret = "test-signing-secret-after-rotation";
    const destination = "https://receiver.parcelis.dev/hook?key=private-value";
    const posts: {
      destination: string;
      event: MaintenanceTicketCreatedWebhook;
      body: string;
      headers: Record<string, string | number>;
    }[] = [];
    let receiverStatus = 503;
    let simulateNetworkError = false;
    let rotateDuringResolution: (() => Promise<unknown>) | undefined;
    const worker = new Worker(
      queueNames.webhooks,
      async (job) => {
        assert.equal(job.name, webhookDeliveryJobName);
        await processQueuedWebhook(prisma, job, {
          resolveAddress: async (hostname) => {
            assert.equal(hostname, "receiver.parcelis.dev");
            if (rotateDuringResolution) await rotateDuringResolution();
            return { address: "8.8.8.8", family: 4 };
          },
          post: async (url, pinned, headers, body) => {
            assert.deepEqual(pinned, { address: "8.8.8.8", family: 4 });
            posts.push({ destination: url.href, event: JSON.parse(body), body, headers });
            if (simulateNetworkError) throw new Error(`Transport error at ${destination} using ${rotatedSecret}`);
            return receiverStatus;
          },
        });
      },
      { ...queueOptions, autorun: false },
    );
    t.after(async () => {
      try {
        await worker.close();
        await queueEvents.close();
        await queue.obliterate({ force: true });
      } finally {
        await Promise.allSettled([queue.close(), prisma.$disconnect()]);
        try {
          await isolated.cleanup();
        } finally {
          await admin.$disconnect();
        }
      }
    });
    await queueEvents.waitUntilReady();

    const organization = await prisma.organization.create({ data: { name: "Webhook test", slug: "webhook-test" } });
    const other = await prisma.organization.create({ data: { name: "Other organization", slug: "other-org" } });
    const organizationId = organization.id;
    const config = {
      organizationId,
      destination,
      signingSecret: originalSecret,
      enabled: true,
      eventTypes: [maintenanceTicketCreatedWebhookType],
    } satisfies Parameters<typeof configureWebhookEndpoint>[1];
    const endpoint = await configureWebhookEndpoint(prisma, config);
    const encrypted = await prisma.webhookEndpoint.findUniqueOrThrow({ where: { organizationId } });
    assert.equal(JSON.stringify(encrypted).includes("private-value"), false);
    assert.equal(JSON.stringify(encrypted).includes(originalSecret), false);

    const snapshot = {
      id: 5,
      ticketNumber: 42,
      title: "Fix hallway light",
      propertyId: 7,
      unitIds: [11, 21],
      categoryId: null,
      status: "new",
      priority: "medium",
      createdAt: "2026-11-28T16:04:00.000Z",
    } as const;
    const enqueueProduction = (id = organizationId) =>
      prisma.$transaction((tx) =>
        queueMaintenanceTicketCreatedWebhook(tx, id, { ...snapshot, unitIds: [...snapshot.unitIds] }),
      );
    const enqueueTest = async () => {
      const delivery = await queueMaintenanceTicketWebhookTest(prisma, organizationId);
      assert.ok(delivery);
      return delivery.id;
    };
    const attemptsFor = (deliveryId: string) =>
      prisma.webhookAttempt.findMany({
        where: { organizationId, deliveryId },
        orderBy: { number: "asc" },
      });
    const dispatch = async () => {
      for (const event of await claimAvailableOutboxEvents(prisma)) await dispatchOutboxEvent(prisma, queues, event);
    };
    const getJob = async (attemptId: string) => {
      const job = await queue.getJob(getWebhookJobId(attemptId));
      assert.ok(job);
      return job;
    };
    const runAttempt = async (deliveryId: string, number = 1) => {
      const attempt = (await attemptsFor(deliveryId))[number - 1];
      assert.ok(attempt);
      await prisma.outboxEvent.update({ where: { id: attempt.outboxEventId }, data: { availableAt: new Date(0) } });
      await dispatch();
      const job = await getJob(attempt.id);
      await job.waitUntilFinished(queueEvents, 10_000);
      return prisma.webhookAttempt.findUniqueOrThrow({ where: { id: attempt.id } });
    };

    assert.equal(await enqueueProduction(other.id), null);
    await assert.rejects(
      prisma.$transaction(async (tx) => {
        await queueMaintenanceTicketCreatedWebhook(tx, organizationId, { ...snapshot, unitIds: [] });
        throw new Error("rollback");
      }),
      /rollback/,
    );
    assert.equal(await prisma.webhookDelivery.count(), 0);
    assert.equal(await prisma.outboxEvent.count(), 0);

    const production = await enqueueProduction();
    assert.ok(production);
    const [first] = await attemptsFor(production.id);
    assert.ok(first);
    await dispatch();
    const originalJob = await getJob(first.id);
    assert.deepEqual(originalJob.data, { organizationId, attemptId: first.id, outboxEventId: first.outboxEventId });
    await originalJob.remove();
    await reconcileDispatchedWebhookJobs(prisma, queue);
    assert.equal(await queue.getWaitingCount(), 1);

    // Leave the job record in Redis without a queue state.
    const redis = await queue.getBackend().client;
    const jobId = getWebhookJobId(first.id);
    await redis.ltrim(queue.toKey("wait"), 1, -1);
    assert.equal(await (await getJob(first.id)).getState(), "unknown");
    const lockKey = queue.toKey(`${jobId}:lock`);
    await redis.set(lockKey, "test-worker", { PX: 30_000 });
    await reconcileDispatchedWebhookJobs(prisma, queue);
    assert.equal(await redis.get(lockKey), "test-worker");
    assert.equal(await (await getJob(first.id)).getState(), "unknown");
    assert.equal(await queue.getWaitingCount(), 0);

    await redis.del(lockKey);
    await reconcileDispatchedWebhookJobs(prisma, queue);
    await reconcileDispatchedWebhookJobs(prisma, queue);
    assert.equal(await queue.getWaitingCount(), 1);
    const restored = await getJob(first.id);
    await processQueuedWebhook(prisma, { id: restored.id, data: { ...restored.data, organizationId: other.id } });
    assert.equal(posts.length, 0);
    void worker.run();
    await restored.waitUntilFinished(queueEvents, 10_000);
    assert.equal((await attemptsFor(production.id))[0]?.status, "retrying");
    assert.equal((await attemptsFor(production.id))[0]?.httpStatus, 503);

    const [firstPost] = posts;
    assert.ok(firstPost);
    assert.deepEqual(firstPost.event, {
      id: production.id,
      type: maintenanceTicketCreatedWebhookType,
      version: 1,
      occurredAt: snapshot.createdAt,
      test: false,
      data: snapshot,
    });
    assert.equal(firstPost.destination, destination);
    const expectedSignature = (post: typeof firstPost, secret: string) =>
      `v1=${createHmac("sha256", secret).update(`${post.headers["X-Parcelis-Webhook-Timestamp"]}.${post.body}`).digest("hex")}`;
    assert.equal(firstPost.headers["X-Parcelis-Webhook-Signature"], expectedSignature(firstPost, originalSecret));

    rotateDuringResolution = () => configureWebhookEndpoint(prisma, { organizationId, signingSecret: rotatedSecret });
    receiverStatus = 204;
    assert.equal((await runAttempt(production.id, 2)).status, "sent");
    rotateDuringResolution = undefined;
    const secondPost = posts[1];
    assert.ok(secondPost);
    assert.deepEqual(secondPost.event, firstPost.event);
    assert.equal(secondPost.headers["X-Parcelis-Webhook-Signature"], expectedSignature(secondPost, rotatedSecret));
    assert.equal(await resendFailedWebhookDelivery(prisma, { organizationId, deliveryId: production.id }), false);

    const synthetic = await enqueueTest();
    receiverStatus = 302;
    const failed = await runAttempt(synthetic);
    assert.equal(failed.status, "failed");
    assert.equal(failed.httpStatus, 302);
    assert.equal(failed.error, "http_error");
    assert.equal(posts[2]?.event.test, true);
    assert.equal(await resendFailedWebhookDelivery(prisma, { organizationId: other.id, deliveryId: synthetic }), false);
    assert.deepEqual(
      (
        await Promise.all([
          resendFailedWebhookDelivery(prisma, { organizationId, deliveryId: synthetic }),
          resendFailedWebhookDelivery(prisma, { organizationId, deliveryId: synthetic }),
        ])
      ).sort(),
      [false, true],
    );
    receiverStatus = 202;
    assert.equal((await runAttempt(synthetic, 2)).status, "sent");
    assert.deepEqual(posts[3]?.event, posts[2]?.event);

    const paused = await enqueueTest();
    await configureWebhookEndpoint(prisma, { organizationId, enabled: false });
    assert.equal(await enqueueProduction(), null);
    assert.equal(await queueMaintenanceTicketWebhookTest(prisma, organizationId), null);
    await configureWebhookEndpoint(prisma, { organizationId, enabled: true });
    assert.equal((await runAttempt(paused)).status, "canceled");

    receiverStatus = 400;
    const previousDestination = await enqueueTest();
    assert.equal((await runAttempt(previousDestination)).status, "failed");
    const moved = await enqueueTest();
    await configureWebhookEndpoint(prisma, { organizationId, destination: "https://receiver.parcelis.dev/changed" });
    assert.equal((await runAttempt(moved)).status, "canceled");
    assert.equal(await resendFailedWebhookDelivery(prisma, { organizationId, deliveryId: previousDestination }), false);

    const deleted = await enqueueTest();
    await prisma.webhookEndpoint.delete({ where: { id: endpoint.id, organizationId } });
    await configureWebhookEndpoint(prisma, { ...config, destination: "https://receiver.parcelis.dev/changed" });
    assert.equal((await runAttempt(deleted)).status, "canceled");
    assert.equal(posts.length, 5);

    const interrupted = await enqueueTest();
    const [orphaned] = await attemptsFor(interrupted);
    assert.ok(orphaned);
    await prisma.outboxEvent.update({
      where: { id: orphaned.outboxEventId },
      data: { status: "dispatched", availableAt: new Date(0) },
    });
    const claim = await claimWebhookAttempt(
      prisma,
      { organizationId, attemptId: orphaned.id, outboxEventId: orphaned.outboxEventId },
      new Date(Date.now() - 60_000),
    );
    assert.ok(claim);
    await reconcileDispatchedWebhookJobs(prisma, queue);
    await (await getJob(orphaned.id)).waitUntilFinished(queueEvents, 10_000);
    assert.equal((await attemptsFor(interrupted))[0]?.error, "interrupted");
    assert.equal(posts.length, 5);
    receiverStatus = 202;
    assert.equal((await runAttempt(interrupted, 2)).status, "sent");

    const exhausted = await enqueueTest();
    simulateNetworkError = true;
    for (const number of [1, 2, 3, 4, 5]) {
      const attempt = await runAttempt(exhausted, number);
      assert.equal(attempt.error, "network_error");
      assert.equal(attempt.status, number < 5 ? "retrying" : "failed");
      assert.equal(attempt.httpStatus, null);
    }
    assert.equal((await attemptsFor(exhausted)).length, 5);
    assert.equal((await prisma.webhookDelivery.findUniqueOrThrow({ where: { id: exhausted } })).status, "failed");

    await prisma.webhookEndpoint.deleteMany({ where: { organizationId } });
    await configureWebhookEndpoint(prisma, { organizationId, destination, eventTypes: config.eventTypes, enabled: true });
    simulateNetworkError = false;
    const unsigned = await enqueueTest();
    assert.equal((await runAttempt(unsigned)).status, "sent");
    const unsignedPost = posts.at(-1);
    assert.ok(unsignedPost);
    assert.equal(unsignedPost.event.id, unsigned);
    assert.equal(unsignedPost.headers["Content-Type"], "application/json");
    assert.equal(unsignedPost.headers["X-Parcelis-Webhook-Timestamp"], undefined);
    assert.equal(unsignedPost.headers["X-Parcelis-Webhook-Signature"], undefined);
  },
);
