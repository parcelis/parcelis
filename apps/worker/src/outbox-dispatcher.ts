import {
  claimAvailableOutboxEvents,
  markOutboxEventDispatched,
  markOutboxEventFailed,
  NotificationDeliveryStatus,
  OutboxEventStatus,
  type OutboxEvent,
  PrismaClient,
  rescheduleOutboxEvent,
} from "@parcelis/db";
import { createHash } from "node:crypto";
import {
  getNotificationEmailJobReference,
  resolveLeaseReminderEmailSchedule,
  isLeaseReminderEligibleNow,
  leaseReminderJobSchema,
  leaseReminderJobName,
  LEASE_REMINDER_GRACE_DAYS,
  LEASE_REMINDER_SUPPRESSED_ERROR,
  notificationEmailOutboxPayloadSchema,
  getOutboxEventContract,
  getOutboxEventJobId,
  getWebhookJobId,
  notificationEmailDeliveryJobSchema,
  notificationEmailJobName,
  outboxEventTypes,
  parseOutboxEventPayload,
  queueNames,
  workerHeartbeatIntervalMs,
} from "@parcelis/jobs";
import type { Queue } from "bullmq";
import { verifyQueuedLeaseReminderEligibility } from "./lease-reminders.js";

// Interval in milliseconds between polling for available outbox events.
const pollIntervalMs = 1_000;
const notificationRecoveryIntervalMs = 60_000;
const notificationRecoveryBatchSize = 100;
const jobRetryOptions = { attempts: 3, backoff: { type: "exponential" as const, delay: 1_000 } };
const webhookJobOptions = {
  ...jobRetryOptions,
  removeOnComplete: { age: 86_400, count: 1_000 },
  removeOnFail: { age: 86_400, count: 1_000 },
};

// Extracts the error message from an unknown error object. If the error is an instance of Error, returns its message; otherwise, converts it to a string.
function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function getOutboxJob(event: OutboxEvent) {
  const contract = getOutboxEventContract(event.eventType, event.schemaVersion);
  const payload = parseOutboxEventPayload(event.eventType, event.schemaVersion, event.payload);
  if (payload.organizationId !== event.organizationId) {
    throw new Error("Outbox payload organization does not match the event organization.");
  }
  return {
    contract,
    jobId: "attemptId" in payload ? getWebhookJobId(payload.attemptId) : getOutboxEventJobId(event.id),
    jobData: contract.jobSchema.parse(
      event.eventType === outboxEventTypes.notificationEmail
        ? getNotificationEmailJobReference(event)
        : { ...payload, outboxEventId: event.id },
    ),
    delay:
      event.eventType === outboxEventTypes.leaseActivation &&
      "activateAt" in payload &&
      typeof payload.activateAt === "string"
        ? Math.max(0, Date.parse(payload.activateAt) - Date.now())
        : event.eventType === outboxEventTypes.leaseReminder
          ? Math.max(0, event.availableAt.getTime() - Date.now())
          : 0,
  };
}

function normalizeJobValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(normalizeJobValue);
  }

  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, normalizeJobValue(item)]),
    );
  }

  return value;
}

function getOutboxJobFingerprint(jobName: string, data: unknown) {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return null;
  }

  const comparableData = Object.fromEntries(Object.entries(data).filter(([key]) => key !== "acceptedMessageId"));

  return createHash("sha256")
    .update(JSON.stringify([jobName, normalizeJobValue(comparableData)]))
    .digest("hex");
}

export async function dispatchOutboxEvent(prisma: PrismaClient, queues: Map<string, Queue>, event: OutboxEvent) {
  const claimToken = event.claimToken;

  if (!claimToken) {
    return;
  }

  let job;

  try {
    job = getOutboxJob(event);
  } catch (error) {
    await markOutboxEventFailed(prisma, {
      id: event.id,
      claimToken,
      error:
        event.eventType === outboxEventTypes.webhookDelivery ? "Invalid webhook outbox event." : getErrorMessage(error),
    });
    return;
  }

  const { contract, jobId, jobData, delay } = job;
  const queue = queues.get(contract.queueName);

  if (!queue) {
    await markOutboxEventFailed(prisma, {
      id: event.id,
      claimToken,
      error: `No queue is configured for ${contract.queueName}.`,
    });
    return;
  }

  try {
    await queue.add(contract.jobName, jobData, {
      jobId,
      ...(delay ? { delay } : {}),
      ...(contract.queueName === queueNames.webhooks ? webhookJobOptions : jobRetryOptions),
    });
  } catch (error) {
    try {
      await rescheduleOutboxEvent(prisma, {
        id: event.id,
        claimToken,
        error: getErrorMessage(error),
      });
    } catch (rescheduleError) {
      console.error(`[parcelis] Could not reschedule outbox event ${event.id}: ${getErrorMessage(rescheduleError)}`);
    }
    return;
  }

  try {
    await markOutboxEventDispatched(prisma, { id: event.id, claimToken });
  } catch (error) {
    console.error(`[parcelis] Could not mark outbox event ${event.id} as dispatched: ${getErrorMessage(error)}`);
  }
}

export async function reconcileDispatchedWebhookJobs(prisma: PrismaClient, queue: Queue) {
  let lastAttemptId: string | undefined;
  const now = new Date();

  while (true) {
    const attempts = await prisma.webhookAttempt.findMany({
      where: {
        id: lastAttemptId ? { gt: lastAttemptId } : undefined,
        delivery: { status: "queued" },
        outboxEvent: { status: OutboxEventStatus.dispatched, availableAt: { lte: now } },
        OR: [{ status: "queued" }, { status: "sending", lockedUntil: { lte: now } }],
      },
      select: { id: true, outboxEvent: true },
      orderBy: { id: "asc" },
      take: 100,
    });

    for (const { id, outboxEvent } of attempts) {
      lastAttemptId = id;
      try {
        const { contract, jobId, jobData } = getOutboxJob(outboxEvent);
        if (contract.queueName !== queue.name || jobId !== getWebhookJobId(id)) {
          throw new Error("Webhook outbox reference does not match the attempt.");
        }

        const job = await queue.getJob(jobId);
        const state = await job?.getState();
        if (job && (state === "failed" || state === "completed")) {
          await job.retry(state, { resetAttemptsMade: true, resetAttemptsStarted: true });
        } else if (!job || state === "unknown") {
          // BullMQ deduplicates by job ID even when the record has no queue state.
          if (job) await job.remove();
          await queue.add(contract.jobName, jobData, { jobId, ...webhookJobOptions });
        }
      } catch {
        console.error(`[parcelis] Could not recover webhook attempt ${id}.`);
      }
    }

    if (attempts.length < 100) return;
  }
}

export async function reconcileSkippedLeaseReminderJobs(
  prisma: PrismaClient,
  queues: Map<string, Queue>,
  now = new Date(),
) {
  const queue = queues.get(queueNames.leasingNotifications);
  if (!queue) return;
  let lastId = 0;
  while (true) {
    const events = await prisma.outboxEvent.findMany({
      where: {
        id: { gt: lastId },
        eventType: outboxEventTypes.leaseReminder,
        status: OutboxEventStatus.dispatched,
        availableAt: { gte: new Date(now.getTime() - (LEASE_REMINDER_GRACE_DAYS + 2) * 86_400_000), lte: now },
      },
      orderBy: { id: "asc" },
      take: notificationRecoveryBatchSize,
    });
    for (const event of events) {
      lastId = event.id;
      try {
        const { jobData, jobId } = getOutboxJob(event);
        const payload = leaseReminderJobSchema.parse(jobData);
        const job = await queue.getJob(jobId);
        const state = job ? await job.getState() : null;
        const matches =
          job && getOutboxJobFingerprint(job.name, job.data) === getOutboxJobFingerprint(leaseReminderJobName, payload);
        if (state === "active" || (matches && (state !== "completed" || job?.returnvalue?.skipped !== true))) continue;
        const [organization, lease] = await Promise.all([
          prisma.organization.findUnique({
            where: { id: event.organizationId },
            select: {
              id: true,
              timeZone: true,
              leaseStartReminderDays: true,
              leaseExpirationReminderDays: true,
            },
          }),
          prisma.lease.findFirst({
            where: { id: payload.leaseId, organizationId: event.organizationId },
            include: { renewal: { select: { id: true } } },
          }),
        ]);
        if (!isLeaseReminderEligibleNow(lease, organization, payload, now)) continue;
        if (job && matches) await job.retry("completed", { resetAttemptsMade: true, resetAttemptsStarted: true });
        else {
          if (job) await job.remove();
          await queue.add(leaseReminderJobName, payload, { jobId, ...jobRetryOptions });
        }
      } catch (error) {
        console.error(`[parcelis] Could not recover lease reminder ${event.id}: ${getErrorMessage(error)}`);
      }
    }
    if (events.length < notificationRecoveryBatchSize) break;
  }
}

export async function reconcileDispatchedNotificationJobs(prisma: PrismaClient, queues: Map<string, Queue>) {
  let lastDeliveryId = 0;

  while (true) {
    const deliveries = await prisma.notificationDelivery.findMany({
      where: {
        id: { gt: lastDeliveryId },
        OR: [
          { status: { in: [NotificationDeliveryStatus.queued, NotificationDeliveryStatus.sending] } },
          {
            status: NotificationDeliveryStatus.failed,
            lastError: LEASE_REMINDER_SUPPRESSED_ERROR,
            providerMessageId: null,
            failedAt: { gte: new Date(Date.now() - (LEASE_REMINDER_GRACE_DAYS + 2) * 86_400_000) },
          },
        ],
        outboxEvent: { is: { status: OutboxEventStatus.dispatched } },
      },
      include: { outboxEvent: true },
      orderBy: { id: "asc" },
      take: notificationRecoveryBatchSize,
    });

    if (deliveries.length === 0) {
      return;
    }

    for (const delivery of deliveries) {
      lastDeliveryId = delivery.id;

      try {
        const event = delivery.outboxEvent;
        if (delivery.status === NotificationDeliveryStatus.failed) {
          const payload = resolveLeaseReminderEmailSchedule(
            notificationEmailOutboxPayloadSchema.parse(event.payload),
            event.idempotencyKey,
          );
          if (
            payload.template?.kind !== "lease-admin-reminder" ||
            payload.organizationId !== event.organizationId ||
            !(await verifyQueuedLeaseReminderEligibility(prisma, payload))
          )
            continue;
          const restored = await prisma.notificationDelivery.updateMany({
            where: {
              id: delivery.id,
              organizationId: event.organizationId,
              status: NotificationDeliveryStatus.failed,
              lastError: LEASE_REMINDER_SUPPRESSED_ERROR,
              providerMessageId: null,
            },
            data: { status: NotificationDeliveryStatus.queued, failedAt: null, lastError: null },
          });
          if (restored.count !== 1) continue;
        }
        const { contract, jobData } = getOutboxJob(event);
        const queue = queues.get(contract.queueName);

        if (!queue) {
          throw new Error(`No queue is configured for ${contract.queueName}.`);
        }

        const jobId = getOutboxEventJobId(event.id);
        const existingJob = await queue.getJob(jobId);
        if (existingJob) {
          const state = await existingJob.getState();
          if (state === "active") continue;
          const matchesReference =
            getOutboxJobFingerprint(existingJob.name, existingJob.data) ===
            getOutboxJobFingerprint(contract.jobName, jobData);
          const legacyJob = matchesReference
            ? undefined
            : notificationEmailDeliveryJobSchema.safeParse(existingJob.data);
          if (
            matchesReference ||
            (existingJob.name === notificationEmailJobName &&
              legacyJob?.success &&
              getOutboxJobFingerprint(existingJob.name, legacyJob.data) ===
                getOutboxJobFingerprint(contract.jobName, { ...(event.payload as object), outboxEventId: event.id }))
          ) {
            if (state === "failed" || state === "completed") {
              const currentDelivery = await prisma.notificationDelivery.findUnique({
                where: { id: delivery.id },
                select: { status: true },
              });
              if (
                currentDelivery?.status === NotificationDeliveryStatus.queued ||
                currentDelivery?.status === NotificationDeliveryStatus.sending
              ) {
                await existingJob.retry(state, { resetAttemptsMade: true, resetAttemptsStarted: true });
              }
            }
            continue;
          }
          // A database reset can reuse an ID retained by an older Redis job.
          await existingJob.remove();
        }

        await queue.add(
          contract.jobName,
          delivery.providerMessageId ? { ...jobData, acceptedMessageId: delivery.providerMessageId } : jobData,
          { jobId, ...jobRetryOptions },
        );
      } catch (error) {
        console.error(`[parcelis] Could not recover notification delivery ${delivery.id}: ${getErrorMessage(error)}`);
      }
    }

    if (deliveries.length < notificationRecoveryBatchSize) {
      return;
    }
  }
}

// Starts the outbox dispatcher, which continuously polls for available outbox events, claims them, and dispatches them to the appropriate queues. Returns a function to stop the dispatcher.
export function startOutboxDispatcher(
  prisma: PrismaClient,
  queues: Map<string, Queue>,
  onSuccessfulPoll?: () => Promise<void>,
) {
  let stopped = false;
  let dispatchInProgress = false;
  let recoveryInProgress: Promise<void> | null = null;
  let nextNotificationRecoveryAt = 0;
  let nextHeartbeatAt = 0;
  let heartbeatInProgress = false;

  // Dispatches available outbox events by claiming them, validating their payloads, and adding them to the appropriate queues. Handles failures and rescheduling as needed.
  const dispatchAvailableEvents = async () => {
    if (stopped || dispatchInProgress) {
      return;
    }

    dispatchInProgress = true;

    // Attempt to claim available outbox events and process them. Any errors during this process are caught and logged.
    try {
      const events = await claimAvailableOutboxEvents(prisma);

      for (const event of events) {
        try {
          await dispatchOutboxEvent(prisma, queues, event);
        } catch (error) {
          console.error(`[parcelis] Could not process outbox event ${event.id}: ${getErrorMessage(error)}`);
        }
      }

      if (!recoveryInProgress && Date.now() >= nextNotificationRecoveryAt) {
        nextNotificationRecoveryAt = Date.now() + notificationRecoveryIntervalMs;
        recoveryInProgress = Promise.resolve()
          .then(async () => {
            const webhookQueue = queues.get(queueNames.webhooks);
            if (webhookQueue) await reconcileDispatchedWebhookJobs(prisma, webhookQueue);
            await reconcileSkippedLeaseReminderJobs(prisma, queues);
            await reconcileDispatchedNotificationJobs(prisma, queues);
          })
          .catch((error) => {
            console.error(`[parcelis] Outbox recovery failed: ${getErrorMessage(error)}`);
          })
          .finally(() => {
            recoveryInProgress = null;
          });
      }
      if (onSuccessfulPoll && !heartbeatInProgress && Date.now() >= nextHeartbeatAt) {
        nextHeartbeatAt = Date.now() + workerHeartbeatIntervalMs;
        heartbeatInProgress = true;
        let heartbeatTimer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            Promise.resolve()
              .then(onSuccessfulPoll)
              .finally(() => {
                heartbeatInProgress = false;
              }),
            new Promise<never>((_resolve, reject) => {
              heartbeatTimer = setTimeout(() => reject(new Error("Heartbeat write timed out.")), 1_000);
            }),
          ]);
        } catch (error) {
          console.error(`[parcelis] Outbox heartbeat failed: ${getErrorMessage(error)}`);
        } finally {
          clearTimeout(heartbeatTimer);
        }
      }
    } catch (error) {
      if (!stopped) {
        console.error(`[parcelis] Outbox dispatch failed: ${getErrorMessage(error)}`);
      }
    } finally {
      dispatchInProgress = false;
    }
  };

  const timer = setInterval(() => void dispatchAvailableEvents(), pollIntervalMs);
  void dispatchAvailableEvents();

  return async function stopOutboxDispatcher() {
    stopped = true;
    clearInterval(timer);

    while (dispatchInProgress || recoveryInProgress) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };
}
