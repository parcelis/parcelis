import { PrismaClient, PrismaPg } from "@parcelis/db";
import {
  getOrganizationPayPalSettings,
  getPayPalConnection,
  payPalCheckIntervalMs,
  PayPalConfigurationError,
  reconcileDuePayPalOrders,
} from "@parcelis/db/paypal";
import {
  createQueueRegistry,
  getRedisConnectionOptions,
  leaseActivationJobName,
  leaseActivationJobSchema,
  leaseExpirationJobName,
  leaseExpirationJobSchema,
  leaseReconciliationJobName,
  notificationEmailJobName,
  queueNames,
  healthJobName,
  emailHealthJobName,
  scheduledHeartbeatKey,
  scheduledHeartbeatTtlSeconds,
  getScheduledRunHeartbeat,
  outboxHeartbeatKey,
  workerHeartbeatKey,
  workerHeartbeatTtlSeconds,
  workerHeartbeatIntervalMs,
  webhookDeliveryJobName,
} from "@parcelis/jobs";
import { UnrecoverableError, Worker } from "bullmq";
import {
  activateScheduledLease,
  endExpiredLease,
  isFinalLeaseJobAttempt,
  reconcileLeaseLifecycle,
  recordLeaseLifecycleFailure,
  startLeaseReconciler,
} from "./lease-activation.js";
import { startOutboxDispatcher } from "./outbox-dispatcher.js";
import { processQueuedNotificationEmail } from "./processors/notification-email.processor.js";
import { processEmailHealthJob } from "./processors/email-health.processor.js";
import { processQueuedWebhook } from "./processors/webhook.processor.js";

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error("DATABASE_URL is required.");
}

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
await prisma.$connect();

const redisConnection = getRedisConnectionOptions();

// Initialize Redis connection and create queues.
const queueRegistry = createQueueRegistry(redisConnection);
const queues = Object.values(queueRegistry);
const queueByName = new Map(queues.map((queue) => [queue.name, queue]));

const notificationEmailWorker = new Worker(
  queueNames.accountNotifications,
  async (job) => {
    if (job.name === healthJobName) return { ok: true };
    if (job.name === emailHealthJobName) {
      return processEmailHealthJob();
    }
    if (job.name !== notificationEmailJobName) {
      throw new Error(`Unsupported account notification job: ${job.name}.`);
    }

    return processQueuedNotificationEmail(prisma, job);
  },
  { connection: redisConnection },
);

const leaseActivationWorker = new Worker(
  queueNames.leasingNotifications,
  async (job) => {
    if (job.name === healthJobName) return { ok: true };
    if (job.name === leaseReconciliationJobName) {
      const result = await reconcileLeaseLifecycle(prisma);
      const heartbeat = getScheduledRunHeartbeat(job, leaseReconciliationJobName);
      if (heartbeat) {
        const client = await queueRegistry.leasingNotifications.getBackend().client;
        await client.set(scheduledHeartbeatKey, JSON.stringify(heartbeat), { EX: scheduledHeartbeatTtlSeconds });
      }
      return result;
    }
    if (job.name === leaseExpirationJobName) {
      const { organizationId, leaseId } = leaseExpirationJobSchema.parse(job.data);
      try {
        return await endExpiredLease(prisma, organizationId, leaseId);
      } catch (error) {
        if (isFinalLeaseJobAttempt(job.attemptsMade, job.opts.attempts)) {
          await recordLeaseLifecycleFailure(prisma, organizationId, leaseId, "lease.expiration_failed", error).catch(
            (recordError) =>
              console.error(`[parcelis] Could not record expiration failure for lease ${leaseId}:`, recordError),
          );
        }
        throw error;
      }
    }
    if (job.name !== leaseActivationJobName) {
      throw new Error(`Unsupported lease activation job: ${job.name}.`);
    }
    const { organizationId, leaseId } = leaseActivationJobSchema.parse(job.data);
    try {
      return await activateScheduledLease(prisma, organizationId, leaseId);
    } catch (error) {
      if (isFinalLeaseJobAttempt(job.attemptsMade, job.opts.attempts)) {
        await recordLeaseLifecycleFailure(prisma, organizationId, leaseId, "lease.activation_failed", error).catch(
          (recordError) =>
            console.error(`[parcelis] Could not record activation failure for lease ${leaseId}:`, recordError),
        );
      }
      throw error;
    }
  },
  { connection: redisConnection },
);

const webhookWorker = new Worker(
  queueNames.webhooks,
  async (job) => {
    if (job.name === healthJobName) return { ok: true };
    if (job.name !== webhookDeliveryJobName) {
      throw new UnrecoverableError("Unsupported webhook job.");
    }
    return processQueuedWebhook(prisma, job);
  },
  { connection: redisConnection, concurrency: 5 },
);
webhookWorker.on("error", () => console.error("[parcelis] Webhook worker error."));

const payPalReconciliationJobName = "paypal.reconcile";
const billingWorker = new Worker(
  queueNames.billingNotifications,
  async (job) => {
    if (job.name === healthJobName) return { ok: true };
    if (job.name !== payPalReconciliationJobName) throw new UnrecoverableError("Unsupported billing job.");
    const configurationErrors = new Set<string>();
    const result = await reconcileDuePayPalOrders(prisma, async (organizationId) => {
      try {
        return getPayPalConnection(await getOrganizationPayPalSettings(prisma, organizationId));
      } catch (error) {
        if (error instanceof PayPalConfigurationError) configurationErrors.add(error.message);
        throw error;
      }
    });
    for (const message of configurationErrors) console.error(`[parcelis] ${message}`);
    if (result.failed) console.warn(`[parcelis] PayPal reconciliation will retry ${result.failed} orders.`);
    return result;
  },
  { connection: redisConnection },
);
billingWorker.on("error", () => console.error("[parcelis] Billing worker error."));
billingWorker.on("failed", () => console.error("[parcelis] Billing job failed."));
const workers = [notificationEmailWorker, leaseActivationWorker, webhookWorker, billingWorker];
await Promise.all(queues.map((queue) => queue.waitUntilReady()));
await Promise.all(workers.map((worker) => worker.waitUntilReady()));
let billingSchedulerTimer: NodeJS.Timeout | undefined;
const registerBillingScheduler = async () => {
  await queueRegistry.billingNotifications.upsertJobScheduler(
    payPalReconciliationJobName,
    { every: payPalCheckIntervalMs },
    { name: payPalReconciliationJobName, data: {}, opts: { removeOnComplete: 100, removeOnFail: 100 } },
  );
  if (billingSchedulerTimer) {
    clearInterval(billingSchedulerTimer);
    billingSchedulerTimer = undefined;
  }
};
void registerBillingScheduler().catch((error) => {
  console.error("[parcelis] PayPal billing scheduler registration failed.", error);
  billingSchedulerTimer = setInterval(() => {
    void registerBillingScheduler().catch((retryError) =>
      console.error("[parcelis] PayPal billing scheduler retry failed.", retryError),
    );
  }, payPalCheckIntervalMs);
});

console.info(`[parcelis] Worker connected to Redis for ${queues.length} queues.`);
const redis = await queueRegistry.accountNotifications.getBackend().client;
let heartbeatInProgress = false;
const publishHeartbeat = async () => {
  if (heartbeatInProgress) return;
  heartbeatInProgress = true;
  try {
    for (const worker of workers) {
      if (worker.isRunning() && !worker.isPaused()) {
        await redis.set(workerHeartbeatKey(worker.name), Date.now(), { EX: workerHeartbeatTtlSeconds });
      }
    }
  } finally {
    heartbeatInProgress = false;
  }
};
const heartbeatTimer = setInterval(() => {
  void publishHeartbeat().catch(() => console.error("[parcelis] Worker heartbeat failed."));
}, workerHeartbeatIntervalMs);
await publishHeartbeat();
const stopOutboxDispatcher = startOutboxDispatcher(prisma, queueByName, async () => {
  await redis.set(outboxHeartbeatKey, Date.now(), { EX: workerHeartbeatTtlSeconds });
});
const stopLeaseReconciler = startLeaseReconciler(prisma, queueRegistry.leasingNotifications);

let isShuttingDown = false;

// Graceful shutdown function for the worker.
async function shutdown(signal: NodeJS.Signals) {
  if (isShuttingDown) {
    return;
  }

  isShuttingDown = true;
  clearInterval(heartbeatTimer);
  if (billingSchedulerTimer) clearInterval(billingSchedulerTimer);
  console.info(`[parcelis] Worker received ${signal}; stopping outbox dispatch and closing connections.`);
  const deadline = setTimeout(() => {
    console.error("[parcelis] Worker shutdown timed out; outstanding claims will expire.");
    process.exit(1);
  }, 10_000);

  try {
    await stopOutboxDispatcher();
    await stopLeaseReconciler();
    await Promise.all(workers.map((worker) => worker.close()));
    await Promise.allSettled(queues.map((queue) => queue.close()));
    await prisma.$disconnect();
    clearTimeout(deadline);
    process.exit(0);
  } catch (error) {
    console.error("[parcelis] Worker shutdown failed:", error);
    process.exit(1);
  }
}

// Handle graceful shutdown on SIGINT and SIGTERM signals.
process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));
