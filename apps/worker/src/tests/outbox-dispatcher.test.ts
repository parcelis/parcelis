import assert from "node:assert/strict";
import test from "node:test";
import type { OutboxEvent, Prisma, PrismaClient } from "@parcelis/db";
import type { Queue } from "bullmq";
import {
  dispatchOutboxEvent,
  reconcileDispatchedNotificationJobs,
  reconcileSkippedLeaseReminderJobs,
  startOutboxDispatcher,
} from "../outbox-dispatcher.js";

function createEvent(overrides: Partial<OutboxEvent> = {}): OutboxEvent {
  return {
    id: 21,
    organizationId: 7,
    eventType: "lease.activate",
    schemaVersion: 1,
    payload: { organizationId: 7, leaseId: 35 },
    idempotencyKey: "lease:35:activate",
    availableAt: new Date(0),
    status: "processing",
    attemptCount: 1,
    lastAttemptAt: new Date("2026-09-26T00:00:00.000Z"),
    lockedUntil: new Date("2026-09-26T00:01:00.000Z"),
    claimToken: "claim-21",
    dispatchedAt: null,
    failedAt: null,
    lastError: null,
    createdAt: new Date("2026-09-26T00:00:00.000Z"),
    updatedAt: new Date("2026-09-26T00:00:00.000Z"),
    ...overrides,
  };
}

test("outbox heartbeat is published only after a successful poll", async (t) => {
  t.mock.method(console, "error", () => {});
  for (const fails of [false, true]) {
    let heartbeats = 0;
    const prisma = {
      outboxEvent: {
        findMany: async () => {
          if (fails) throw new Error("Database unavailable");
          return [];
        },
      },
      notificationDelivery: { findMany: async () => [] },
    } as unknown as PrismaClient;
    const stop = startOutboxDispatcher(prisma, new Map(), async () => {
      heartbeats++;
    });
    await stop();
    assert.equal(heartbeats, fails ? 0 : 1);
  }
});

test("outbox heartbeat is throttled to fifteen seconds while dispatch keeps polling", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 0 });
  let polls = 0;
  let heartbeats = 0;
  const prisma = {
    outboxEvent: {
      findMany: async () => {
        polls++;
        return [];
      },
    },
    notificationDelivery: { findMany: async () => [] },
  } as unknown as PrismaClient;
  const stop = startOutboxDispatcher(prisma, new Map(), async () => {
    heartbeats++;
  });
  t.after(stop);
  await new Promise(setImmediate);
  assert.equal(heartbeats, 1);
  for (let second = 1; second <= 15; second++) {
    t.mock.timers.tick(1_000);
    await new Promise(setImmediate);
    assert.equal(heartbeats, second < 15 ? 1 : 2);
  }
  assert.equal(polls, 16);
});

test("a stalled outbox heartbeat has a bounded wait and a distinct error", { timeout: 3_000 }, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 0 });
  const errors = t.mock.method(console, "error", () => {});
  let polls = 0;
  let heartbeats = 0;
  const prisma = {
    outboxEvent: {
      findMany: async () => {
        polls++;
        return [];
      },
    },
    notificationDelivery: { findMany: async () => [] },
  } as unknown as PrismaClient;
  const stop = startOutboxDispatcher(prisma, new Map(), () => {
    heartbeats++;
    return new Promise(() => {});
  });
  await new Promise(setImmediate);
  t.mock.timers.tick(1_000);
  await new Promise(setImmediate);
  assert.match(String(errors.mock.calls[0]?.arguments[0]), /Outbox heartbeat failed: Heartbeat write timed out/);
  t.mock.timers.tick(1_000);
  await new Promise(setImmediate);
  assert.equal(polls, 2);
  for (let second = 3; second <= 16; second++) {
    t.mock.timers.tick(1_000);
    await new Promise(setImmediate);
  }
  assert.equal(heartbeats, 1);
  assert.equal(polls, 16);
  await stop();
});

test("a rejected outbox heartbeat is not logged as a dispatch failure", async (t) => {
  const errors = t.mock.method(console, "error", () => {});
  const prisma = {
    outboxEvent: { findMany: async () => [] },
    notificationDelivery: { findMany: async () => [] },
  } as unknown as PrismaClient;
  const stop = startOutboxDispatcher(prisma, new Map(), async () => {
    throw new Error("Redis unavailable");
  });
  await stop();
  assert.match(String(errors.mock.calls[0]?.arguments[0]), /Outbox heartbeat failed: Redis unavailable/);
});

function createPrisma(event: OutboxEvent, failDispatchedUpdate = false) {
  let current = event;
  let shouldFailDispatchedUpdate = failDispatchedUpdate;

  const prisma = {
    outboxEvent: {
      findFirstOrThrow: async () => ({ attemptCount: current.attemptCount }),
      findUniqueOrThrow: async () => current,
      updateMany: async ({
        where,
        data,
      }: {
        where: { id: number; claimToken: string };
        data: Record<string, unknown>;
      }) => {
        if (where.id !== current.id || where.claimToken !== current.claimToken) return { count: 0 };
        if (data.status === "dispatched" && shouldFailDispatchedUpdate) {
          shouldFailDispatchedUpdate = false;
          return { count: 0 };
        }

        current = { ...current, ...data } as OutboxEvent;
        return { count: 1 };
      },
    },
  };

  return { prisma: prisma as unknown as PrismaClient, getEvent: () => current };
}

test("redis failure reschedules the event without losing it", async () => {
  const event = createEvent();
  const { prisma, getEvent } = createPrisma(event);
  const queue = {
    add: async () => {
      throw new Error("Redis unavailable");
    },
  } as unknown as Queue;

  await dispatchOutboxEvent(prisma, new Map([["leasing-notifications", queue]]), event);

  assert.equal(getEvent().status, "pending");
  assert.equal(getEvent().lastError, "Redis unavailable");
  assert.equal(getEvent().claimToken, null);
  assert.ok(getEvent().availableAt > event.availableAt);
});

test("malformed or unsupported events are retained as failed", async () => {
  const event = createEvent({ eventType: "unknown.event" });
  const { prisma, getEvent } = createPrisma(event);

  await dispatchOutboxEvent(prisma, new Map(), event);

  assert.equal(getEvent().status, "failed");
  assert.match(getEvent().lastError ?? "", /Unsupported outbox event/);
  assert.equal(getEvent().claimToken, null);
});

test("a retry after enqueue succeeds uses the same BullMQ job ID", async () => {
  const event = createEvent();
  const { prisma } = createPrisma(event, true);
  const jobIds: string[] = [];
  const queue = {
    add: async (_name: string, _data: unknown, options: { jobId: string }) => {
      jobIds.push(options.jobId);
      return {};
    },
  } as unknown as Queue;
  const originalConsoleError = console.error;
  console.error = () => {};

  try {
    await dispatchOutboxEvent(prisma, new Map([["leasing-notifications", queue]]), event);
    await dispatchOutboxEvent(prisma, new Map([["leasing-notifications", queue]]), event);
  } finally {
    console.error = originalConsoleError;
  }

  assert.deepEqual(jobIds, ["outbox-event-21", "outbox-event-21"]);
});

test("lease activation events enqueue a delayed job", async () => {
  const activateAt = new Date(Date.now() + 60_000).toISOString();
  const event = createEvent({ payload: { organizationId: 7, leaseId: 35, activateAt } });
  const { prisma } = createPrisma(event);
  let delay = 0;
  const queue = {
    add: async (_name: string, _data: unknown, options: { delay: number }) => {
      delay = options.delay;
      return {};
    },
  } as unknown as Queue;

  const beforeDispatch = Date.now();
  await dispatchOutboxEvent(prisma, new Map([["leasing-notifications", queue]]), event);
  const afterDispatch = Date.now();

  assert.ok(delay <= Date.parse(activateAt) - beforeDispatch);
  assert.ok(delay >= Date.parse(activateAt) - afterDispatch);
});

test("an event with a mismatched payload organization fails before enqueueing", async () => {
  const event = createEvent({ payload: { organizationId: 8, leaseId: 35 } });
  const { prisma, getEvent } = createPrisma(event);
  const queue = { add: async () => assert.fail("Invalid organization must not be enqueued") } as unknown as Queue;
  await dispatchOutboxEvent(prisma, new Map([["leasing-notifications", queue]]), event);
  assert.equal(getEvent().status, "failed");
  assert.match(getEvent().lastError ?? "", /organization does not match/);
  assert.equal(getEvent().claimToken, null);
});

test("notification email events dispatch to account-notifications", async () => {
  const event = createEvent({
    eventType: "notification.email",
    payload: {
      organizationId: 7,
      recipientId: 9,
      recipientType: "tenant",
      email: "tenant@example.com",
      subject: "Reminder",
      body: "Your rent is due",
    },
  });
  const { prisma, getEvent } = createPrisma(event);
  const queue = {
    add: async (
      name: string,
      data: unknown,
      options: { jobId: string; attempts: number; backoff: { type: string; delay: number } },
    ) => {
      assert.equal(name, "notification.email.v1");
      assert.deepEqual(data, {
        organizationId: 7,
        outboxEventId: 21,
        outboxEventCreatedAt: event.createdAt.toISOString(),
      });
      assert.equal(options.jobId, "outbox-event-21");
      assert.equal(options.attempts, 3);
      assert.deepEqual(options.backoff, { type: "exponential", delay: 1_000 });
      return {};
    },
  } as unknown as Queue;

  await dispatchOutboxEvent(prisma, new Map([["account-notifications", queue]]), event);

  assert.equal(getEvent().status, "dispatched");
  assert.equal(getEvent().claimToken, null);
});

test("reconciles dispatched email deliveries when their BullMQ job is missing", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-07-03T12:00:00Z").getTime() });
  const event = createEvent({
    eventType: "notification.email",
    status: "dispatched",
    claimToken: null,
    lockedUntil: null,
    dispatchedAt: new Date("2026-09-26T00:00:00.000Z"),
    payload: {
      organizationId: 7,
      recipientId: 9,
      recipientType: "tenant",
      email: "tenant@example.com",
      subject: "Reminder",
      body: "Your rent is due",
    },
  });
  const deliveries = Array.from({ length: 101 }, (_, index) => ({
    id: index + 14,
    status: "queued",
    outboxEvent: { ...event, id: event.id + index },
  }));
  const cursors: number[] = [];
  const prisma = {
    notificationDelivery: {
      findMany: async (args: {
        where: Prisma.NotificationDeliveryWhereInput & { id: { gt: number } };
        take: number;
      }) => {
        assert.deepEqual(args.where.OR, [
          { status: { in: ["queued", "sending"] } },
          {
            status: "failed",
            lastError: "Lease reminder is no longer eligible.",
            providerMessageId: null,
            failedAt: { gte: new Date("2026-06-30T12:00:00Z") },
          },
        ]);
        assert.deepEqual(args.where.outboxEvent, { is: { status: "dispatched" } });
        assert.equal(args.take, 100);
        assert.equal(args.where.id.gt, [0, 113][cursors.length]);
        cursors.push(args.where.id.gt);
        return deliveries.filter((delivery) => delivery.id > args.where.id.gt).slice(0, args.take);
      },
    },
  } as unknown as PrismaClient;
  const added: Array<{
    name: string;
    data: unknown;
    options: { jobId: string; attempts: number; backoff: { type: string; delay: number } };
  }> = [];
  const queue = {
    getJob: async () => undefined,
    add: async (
      name: string,
      data: unknown,
      options: { jobId: string; attempts: number; backoff: { type: string; delay: number } },
    ) => added.push({ name, data, options }),
  } as unknown as Queue;

  await reconcileDispatchedNotificationJobs(prisma, new Map([["account-notifications", queue]]));

  assert.deepEqual(cursors, [0, 113]);
  assert.deepEqual(
    added,
    deliveries.map((delivery) => ({
      name: "notification.email.v1",
      data: {
        organizationId: 7,
        outboxEventId: delivery.outboxEvent.id,
        outboxEventCreatedAt: event.createdAt.toISOString(),
      },
      options: {
        jobId: `outbox-event-${delivery.outboxEvent.id}`,
        attempts: 3,
        backoff: { type: "exponential", delay: 1_000 },
      },
    })),
  );
});

test("does not redispatch a notification when its BullMQ job still exists", async () => {
  const event = createEvent({
    eventType: "notification.email",
    status: "dispatched",
    claimToken: null,
    lockedUntil: null,
    dispatchedAt: new Date("2026-09-26T00:00:00.000Z"),
    payload: {
      organizationId: 7,
      recipientId: 9,
      recipientType: "tenant",
      email: "tenant@example.com",
      subject: "Reminder",
      body: "Your rent is due",
    },
  });
  const prisma = {
    notificationDelivery: {
      findMany: async () => [{ id: 14, status: "sending", outboxEvent: event }],
    },
  } as unknown as PrismaClient;
  let readded = false;
  const queue = {
    getJob: async () => ({
      id: "outbox-event-21",
      name: "notification.email.v1",
      data: {
        organizationId: event.organizationId,
        outboxEventId: event.id,
        outboxEventCreatedAt: event.createdAt.toISOString(),
      },
      getState: async () => "waiting",
    }),
    add: async () => {
      readded = true;
    },
  } as unknown as Queue;

  await reconcileDispatchedNotificationJobs(prisma, new Map([["account-notifications", queue]]));
  assert.equal(readded, false);
});

for (const [state, currentStatus, shouldRetry] of [
  ["waiting", "sending", false],
  ["failed", "sending", true],
  ["completed", "sending", true],
  ["failed", "failed", false],
] as const) {
  test(`recovers a matching ${state} legacy job when the delivery is ${currentStatus}`, async (t) => {
    const payload = {
      organizationId: 7,
      recipientId: 9,
      recipientType: "tenant",
      email: "tenant@example.com",
      subject: "Reminder",
      body: "Your rent is due",
    };
    const event = createEvent({ eventType: "notification.email", status: "dispatched", payload });
    const prisma = {
      notificationDelivery: {
        findMany: async () => [{ id: 14, status: "sending", providerMessageId: "smtp-accepted", outboxEvent: event }],
        findUnique: async () => ({ status: currentStatus }),
      },
    } as unknown as PrismaClient;
    const existingJob = {
      name: "notification.email.v1",
      data: { ...payload, outboxEventId: event.id, acceptedMessageId: "legacy-accepted" },
      getState: async () => state,
      updateData: t.mock.fn(),
      remove: t.mock.fn(),
      retry: t.mock.fn(),
    };
    const add = t.mock.fn();
    const queue = { getJob: async () => existingJob, add } as unknown as Queue;

    await reconcileDispatchedNotificationJobs(prisma, new Map([["account-notifications", queue]]));

    assert.equal(existingJob.updateData.mock.callCount(), 0);
    assert.equal(existingJob.remove.mock.callCount(), 0);
    assert.equal(add.mock.callCount(), 0);
    assert.deepEqual(
      existingJob.retry.mock.calls.map((call) => call.arguments),
      shouldRetry ? [[state, { resetAttemptsMade: true, resetAttemptsStarted: true }]] : [],
    );
  });
}

test("notification recovery processes a second page after a full batch", async () => {
  const payload = {
    organizationId: 7,
    recipientId: 9,
    recipientType: "tenant",
    email: "tenant@example.com",
    subject: "Reminder",
    body: "Your rent is due",
  };
  const delivery = (id: number) => ({
    id,
    status: "queued",
    outboxEvent: createEvent({ id: id + 1000, eventType: "notification.email", status: "dispatched", payload }),
  });
  const firstPage = Array.from({ length: 100 }, (_, index) => delivery(index + 1));
  const secondPage = [delivery(101)];
  const cursors: number[] = [];
  const prisma = {
    notificationDelivery: {
      findMany: async ({ where, take }: { where: { id: { gt: number } }; take: number }) => {
        cursors.push(where.id.gt);
        assert.equal(take, 100);
        return where.id.gt === 0 ? firstPage : secondPage;
      },
    },
  } as unknown as PrismaClient;
  const checkedJobIds: string[] = [];
  const queue = {
    getJob: async (jobId: string) => {
      checkedJobIds.push(jobId);
      return {
        id: jobId,
        name: "notification.email.v1",
        data: {
          organizationId: 7,
          outboxEventId: Number(jobId.replace("outbox-event-", "")),
          outboxEventCreatedAt: "2026-09-26T00:00:00.000Z",
        },
        getState: async () => "waiting",
      };
    },
    add: async () => assert.fail("Existing jobs must not be restored"),
  } as unknown as Queue;

  await reconcileDispatchedNotificationJobs(prisma, new Map([["account-notifications", queue]]));

  assert.deepEqual(cursors, [0, 100]);
  assert.equal(checkedJobIds.length, 101);
  assert.equal(checkedJobIds.at(-1), "outbox-event-1101");
});

test("recovery carries the accepted SMTP message ID into a replacement job", async () => {
  const event = createEvent({
    eventType: "notification.email",
    status: "dispatched",
    payload: {
      organizationId: 7,
      recipientId: 9,
      recipientType: "tenant",
      email: "tenant@example.com",
      subject: "Reminder",
      body: "Your rent is due",
    },
  });
  const prisma = {
    notificationDelivery: {
      findMany: async () => [{ id: 14, status: "sending", providerMessageId: "smtp-accepted-123", outboxEvent: event }],
    },
  } as unknown as PrismaClient;
  let recoveredData: unknown;
  const queue = {
    getJob: async () => undefined,
    add: async (_name: string, data: unknown) => {
      recoveredData = data;
    },
  } as unknown as Queue;

  await reconcileDispatchedNotificationJobs(prisma, new Map([["account-notifications", queue]]));

  assert.deepEqual(recoveredData, {
    organizationId: 7,
    outboxEventId: event.id,
    outboxEventCreatedAt: event.createdAt.toISOString(),
    acceptedMessageId: "smtp-accepted-123",
  });
});

test("graceful shutdown drains the already claimed batch", { timeout: 10_000 }, async (t) => {
  const events = [
    createEvent({ id: 21, status: "pending", claimToken: null }),
    createEvent({ id: 22, status: "pending", claimToken: null }),
  ];
  const prisma = {
    outboxEvent: {
      findMany: async ({ select }: { select?: unknown }) =>
        select ? events.map(({ id }) => ({ id })) : events.map((event) => ({ ...event })),
      updateMany: async ({
        where,
        data,
      }: {
        where: { id: number; claimToken?: string };
        data: Record<string, unknown>;
      }) => {
        const event = events.find((event) => event.id === where.id);
        if (!event || (where.claimToken && event.claimToken !== where.claimToken)) return { count: 0 };
        const { attemptCount, ...fields } = data;
        Object.assign(event, fields);
        if (attemptCount) event.attemptCount += (attemptCount as { increment: number }).increment;
        return { count: 1 };
      },
      findUniqueOrThrow: async ({ where }: { where: { id: number } }) => events.find((event) => event.id === where.id),
    },
    notificationDelivery: {
      findMany: async () => [],
    },
  } as unknown as PrismaClient;
  let releaseFirst!: () => void;
  let notifyStarted!: () => void;
  const firstJobStarted = new Promise<void>((resolve) => {
    notifyStarted = resolve;
  });
  const firstJobReleased = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const jobIds: string[] = [];
  const queue = {
    add: async (_name: string, _data: unknown, options: { jobId: string }) => {
      jobIds.push(options.jobId);
      if (jobIds.length === 1) {
        notifyStarted();
        await firstJobReleased;
      }
      return {};
    },
  } as unknown as Queue;
  const stop = startOutboxDispatcher(prisma, new Map([["leasing-notifications", queue]]));
  t.after(async () => {
    releaseFirst();
    await stop();
  });
  await firstJobStarted;
  const stopping = stop();
  releaseFirst();
  await stopping;
  assert.deepEqual(jobIds, ["outbox-event-21", "outbox-event-22"]);
  assert.ok(events.every((event) => event.status === "dispatched" && event.claimToken === null));
});

for (const state of ["completed", "failed", "active", "waiting", "delayed"] as const) {
  test(`recovery handles a stale ${state} job after an outbox ID is reused`, async () => {
    const event = createEvent({
      eventType: "notification.email",
      status: "dispatched",
      payload: {
        organizationId: 7,
        recipientId: 9,
        recipientType: "user",
        email: "person@example.com",
        subject: "Verify your email",
        body: "Verification requested",
      },
    });
    const prisma = {
      notificationDelivery: {
        findMany: async () => [{ id: 1, status: "queued", outboxEvent: event }],
      },
    } as unknown as PrismaClient;
    let removed = false;
    let added = false;
    const queue = {
      getJob: async () => ({
        name: "notification.email.v1",
        data: {
          ...(event.payload as object),
          email: "stale@example.com",
          outboxEventId: event.id,
        },
        timestamp: event.createdAt.getTime(),
        getState: async () => state,
        remove: async () => {
          removed = true;
        },
      }),
      add: async (_name: string, data: unknown) => {
        assert.ok(removed);
        assert.deepEqual(data, {
          organizationId: event.organizationId,
          outboxEventId: event.id,
          outboxEventCreatedAt: event.createdAt.toISOString(),
        });
        added = true;
      },
    } as unknown as Queue;
    await reconcileDispatchedNotificationJobs(prisma, new Map([["account-notifications", queue]]));
    const active = state === "active";
    assert.equal(removed, !active);
    assert.equal(added, !active);
  });
}

test("skipped lease jobs recover only when eligible, without retrying successful or active jobs", async () => {
  const now = new Date("2026-07-03T12:00:00Z");
  const payload = { organizationId: 7, leaseId: 42, kind: "start", targetDate: "2026-07-10", remindOn: "2026-07-03" };
  for (const scenario of ["restore", "disabled", "expired-window", "sent", "active", "missing"] as const) {
    let retried = 0;
    let added = 0;
    const event = createEvent({
      eventType: "lease.remind",
      payload,
      status: "dispatched",
      availableAt: new Date("2026-07-03Z"),
    });
    const prisma = {
      outboxEvent: { findMany: async () => [event] },
      organization: {
        findUnique: async () => ({
          id: 7,
          timeZone: "UTC",
          leaseStartReminderDays: scenario === "disabled" ? null : 7,
          leaseExpirationReminderDays: 30,
        }),
      },
      lease: {
        findFirst: async () => ({
          id: 42,
          organizationId: 7,
          status: "scheduled",
          termType: "fixed",
          startsOn: new Date("2026-07-10Z"),
          endsOn: null,
          archivedAt: null,
          renewal: null,
          continueMonthToMonthAfterEnd: false,
        }),
      },
    } as unknown as PrismaClient;
    const queue = {
      getJob: async () =>
        scenario === "missing"
          ? null
          : {
              name: "lease.remind.v1",
              data: { ...payload, outboxEventId: event.id },
              returnvalue: { skipped: scenario !== "sent" },
              getState: async () => (scenario === "active" ? "active" : "completed"),
              retry: async () => {
                retried++;
              },
            },
      add: async () => {
        added++;
      },
    } as unknown as Queue;
    await reconcileSkippedLeaseReminderJobs(
      prisma,
      new Map([["leasing-notifications", queue]]),
      scenario === "expired-window" ? new Date("2026-07-05T12:00:00Z") : now,
    );
    assert.equal(retried, scenario === "restore" ? 1 : 0, scenario);
    assert.equal(added, scenario === "missing" ? 1 : 0, scenario);
  }
});

test("suppressed reminder emails recover only inside their original window and retain delivery deduplication", async () => {
  for (const suppressed of [true, false]) {
    let rearmed = 0;
    let retries = 0;
    const now = new Date();
    const targetDate = new Date(now.getTime() + 7 * 86_400_000).toISOString().slice(0, 10);
    const payload = {
      organizationId: 7,
      recipientId: 2,
      recipientType: "organization_admin",
      email: "admin@example.test",
      subject: "Reminder",
      body: "Reminder",
      template: {
        kind: "lease-admin-reminder",
        reminderKind: "start",
        propertyName: "Oak",
        unitLabel: "2B",
        leaseId: 42,
        relevantDate: targetDate,
        remindOn: now.toISOString().slice(0, 10),
        leaseUrl: "https://example.test/leases/42",
      },
    };
    const event = createEvent({ eventType: "notification.email", status: "dispatched", payload });
    const prisma = {
      notificationDelivery: {
        findMany: async () => [{ id: 1, status: "failed", outboxEvent: event }],
        updateMany: async ({ where }: { where: { status: string; lastError: string; providerMessageId: null } }) => {
          assert.equal(where.status, "failed");
          assert.equal(where.lastError, "Lease reminder is no longer eligible.");
          assert.equal(where.providerMessageId, null);
          rearmed++;
          return { count: 1 };
        },
        findUnique: async () => ({ status: "queued" }),
      },
      organization: {
        findUnique: async () => ({
          id: 7,
          timeZone: "UTC",
          leaseStartReminderDays: suppressed ? 7 : null,
          leaseExpirationReminderDays: 30,
        }),
      },
      lease: {
        findFirst: async () => ({
          id: 42,
          organizationId: 7,
          status: "scheduled",
          startsOn: new Date(targetDate),
          archivedAt: null,
        }),
      },
      organizationMembership: { findFirst: async () => ({ user: { email: "admin@example.test" } }) },
    } as unknown as PrismaClient;
    const queue = {
      getJob: async () => ({
        name: "notification.email.v1",
        data: { organizationId: 7, outboxEventId: event.id, outboxEventCreatedAt: event.createdAt.toISOString() },
        getState: async () => "completed",
        retry: async () => {
          retries++;
        },
      }),
    } as unknown as Queue;
    await reconcileDispatchedNotificationJobs(prisma, new Map([["account-notifications", queue]]));
    assert.equal(rearmed, suppressed ? 1 : 0);
    assert.equal(retries, suppressed ? 1 : 0);
  }
});

test("a blocked reminder recovery neither blocks polling and heartbeats nor starts overlapping scans", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 0 });
  let polls = 0;
  let heartbeats = 0;
  let scans = 0;
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const prisma = {
    outboxEvent: {
      findMany: async ({ where }: { where: { eventType?: string } }) => {
        if (where.eventType === "lease.remind") {
          scans++;
          await blocked;
        } else polls++;
        return [];
      },
    },
    notificationDelivery: { findMany: async () => [] },
  } as unknown as PrismaClient;
  const stop = startOutboxDispatcher(prisma, new Map([["leasing-notifications", {} as Queue]]), async () => {
    heartbeats++;
  });
  try {
    await new Promise(setImmediate);
    for (let second = 0; second < 65; second++) {
      t.mock.timers.tick(1_000);
      await new Promise(setImmediate);
    }
    assert.equal(polls, 66);
    assert.equal(scans, 1);
    assert.equal(heartbeats, 5);
  } finally {
    release();
    await new Promise(setImmediate);
    await stop();
  }
});

test("pending v1 reminder emails without remindOn still dispatch after upgrade", async () => {
  const event = createEvent({
    eventType: "notification.email",
    idempotencyKey: "lease-reminder:42:start:2026-07-10:2026-07-03:user:12",
    payload: {
      organizationId: 7,
      recipientId: 12,
      recipientType: "organization_admin",
      email: "admin@example.test",
      subject: "Reminder",
      body: "Reminder",
      template: {
        kind: "lease-admin-reminder",
        reminderKind: "start",
        propertyName: "Oak",
        unitLabel: "2B",
        leaseId: 42,
        relevantDate: "2026-07-10",
        leaseUrl: "https://example.test/leases/42",
      },
    },
  });
  const { prisma, getEvent } = createPrisma(event);
  let queued = 0;
  const queue = {
    add: async (name: string) => {
      assert.equal(name, "notification.email.v1");
      queued++;
    },
  } as unknown as Queue;
  await dispatchOutboxEvent(prisma, new Map([["account-notifications", queue]]), event);
  assert.equal(queued, 1);
  assert.equal(getEvent().status, "dispatched");
});
