import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@parcelis/db";
import { notificationEmailOutboxPayloadSchema } from "@parcelis/jobs";
import {
  formatLeaseReminderSubject,
  getLeaseUrl,
  processLeaseReminder,
  reconcileLeaseReminders,
  verifyQueuedLeaseReminderEligibility,
  resolveQueuedLeaseReminderRecipient,
} from "../lease-reminders.js";

test("processLeaseReminder enqueues emails only for active organization administrators with idempotency keys", async () => {
  const recorded: Array<{ idempotencyKey: string; payload: { email: string; recipientId: number } }> = [];
  const prisma = {
    organization: {
      findUnique: async () => ({
        id: 7,
        slug: "oak-mgmt",
        timeZone: "UTC",
        leaseStartReminderDays: 7,
        leaseExpirationReminderDays: 30,
      }),
    },
    lease: {
      findFirst: async () => ({
        id: 42,
        organizationId: 7,
        status: "scheduled",
        termType: "fixed",
        startsOn: new Date("2026-07-10T00:00:00.000Z"),
        endsOn: new Date("2027-07-09T00:00:00.000Z"),
        continueMonthToMonthAfterEnd: false,
        archivedAt: null,
        property: { name: "Oak Manor" },
        unit: { name: "2B" },
        renewal: null,
      }),
    },
    organizationMembership: {
      findMany: async ({ where }: { where: { organizationId: number; role: { in: string[] } } }) => {
        assert.equal(where.organizationId, 7);
        assert.deepEqual(where.role.in, ["owner", "administrator"]);
        assert.deepEqual((where as typeof where & { user: unknown }).user, { accountStatus: "active" });
        return [
          { user: { id: 1, email: "owner@oak.test", name: "Owner" } },
          { user: { id: 2, email: "admin@oak.test", name: "Admin" } },
        ];
      },
    },
    $transaction: async (callback: (tx: unknown) => Promise<void>) => {
      const tx = {
        outboxEvent: {
          createMany: async ({
            data,
          }: {
            data: { idempotencyKey: string; payload: { email: string; recipientId: number } };
          }) => {
            recorded.push(data);
          },
          findUniqueOrThrow: async ({
            where,
          }: {
            where: { organizationId_idempotencyKey: { idempotencyKey: string } };
          }) => {
            const match = recorded.find(
              (item) => item.idempotencyKey === where.organizationId_idempotencyKey.idempotencyKey,
            );
            return {
              id: recorded.length,
              eventType: "notification.email",
              schemaVersion: 1,
              payload: match?.payload,
              idempotencyKey: where.organizationId_idempotencyKey.idempotencyKey,
            };
          },
        },
        notificationDelivery: {
          createMany: async () => undefined,
          findUniqueOrThrow: async ({ where }: { where: { outboxEventId: number } }) => ({
            id: where.outboxEventId,
            outboxEventId: where.outboxEventId,
            status: "queued",
          }),
        },
      };
      await callback(tx);
    },
  } as unknown as PrismaClient;

  const result = await processLeaseReminder(
    prisma,
    {
      organizationId: 7,
      leaseId: 42,
      kind: "start",
      targetDate: "2026-07-10",
      remindOn: "2026-07-03",
    },
    new Date("2026-07-03T10:00:00.000Z"),
  );

  assert.deepEqual(result, { sent: 2, skipped: false });
  assert.equal(recorded.length, 2);
  assert.equal(recorded[0]?.idempotencyKey, "lease-reminder:42:start:2026-07-10:2026-07-03:user:1");
  assert.equal(recorded[1]?.idempotencyKey, "lease-reminder:42:start:2026-07-10:2026-07-03:user:2");
});

test("processLeaseReminder suppresses reminder when lease has ended", async () => {
  const prisma = {
    organization: {
      findUnique: async () => ({
        id: 7,
        slug: "oak-mgmt",
        timeZone: "UTC",
        leaseStartReminderDays: 7,
        leaseExpirationReminderDays: 30,
      }),
    },
    lease: {
      findFirst: async () => ({
        id: 42,
        organizationId: 7,
        status: "ended",
        termType: "fixed",
        startsOn: new Date("2026-07-10T00:00:00.000Z"),
        endsOn: new Date("2027-07-09T00:00:00.000Z"),
        continueMonthToMonthAfterEnd: false,
        archivedAt: null,
        property: { name: "Oak Manor" },
        unit: { name: "2B" },
        renewal: null,
      }),
    },
  } as unknown as PrismaClient;

  const result = await processLeaseReminder(
    prisma,
    {
      organizationId: 7,
      leaseId: 42,
      kind: "start",
      targetDate: "2026-07-10",
      remindOn: "2026-07-03",
    },
    new Date("2026-07-03T10:00:00.000Z"),
  );

  assert.deepEqual(result, { sent: 0, skipped: true });
});

test("processLeaseReminder returns retryAt when dispatched early relative to organization timezone", async () => {
  const prisma = {
    organization: {
      findUnique: async () => ({
        id: 7,
        slug: "oak-mgmt",
        timeZone: "America/Los_Angeles",
        leaseStartReminderDays: 7,
        leaseExpirationReminderDays: 30,
      }),
    },
    lease: {
      findFirst: async () => ({
        id: 42,
        organizationId: 7,
        status: "scheduled",
        termType: "fixed",
        startsOn: new Date("2026-07-10T00:00:00.000Z"),
        endsOn: new Date("2027-07-09T00:00:00.000Z"),
        continueMonthToMonthAfterEnd: false,
        archivedAt: null,
        property: { name: "Oak Manor" },
        unit: { name: "2B" },
        renewal: null,
      }),
    },
  } as unknown as PrismaClient;

  // 2026-07-03T02:00:00Z is still 2026-07-02 19:00 in America/Los_Angeles (before 2026-07-03).
  const result = await processLeaseReminder(
    prisma,
    {
      organizationId: 7,
      leaseId: 42,
      kind: "start",
      targetDate: "2026-07-10",
      remindOn: "2026-07-03",
    },
    new Date("2026-07-03T02:00:00.000Z"),
  );

  assert.equal(result.sent, 0);
  assert.equal(result.skipped, true);
  assert.equal("retryAt" in result ? result.retryAt?.toISOString() : undefined, "2026-07-03T07:00:00.000Z");
});

test("getLeaseUrl requires a valid public URL in production and uses WEB_ORIGIN fallback", () => {
  const previousEnvironment = process.env.ENVIRONMENT;
  const previousNodeEnv = process.env.NODE_ENV;
  const previousNextAuthUrl = process.env.NEXTAUTH_URL;
  const previousWebOrigin = process.env.WEB_ORIGIN;

  try {
    process.env.ENVIRONMENT = "production";
    delete process.env.NEXTAUTH_URL;
    delete process.env.WEB_ORIGIN;
    assert.throws(() => getLeaseUrl("oak-mgmt", 42), /NEXTAUTH_URL or WEB_ORIGIN/);

    process.env.WEB_ORIGIN = "https://app.parcelis.example";
    assert.equal(getLeaseUrl("oak-mgmt", 42), "https://app.parcelis.example/o/oak-mgmt/leases/42");

    process.env.NEXTAUTH_URL = "ftp://invalid.example";
    assert.throws(() => getLeaseUrl("oak-mgmt", 42), /http or https/);
  } finally {
    if (previousEnvironment === undefined) delete process.env.ENVIRONMENT;
    else process.env.ENVIRONMENT = previousEnvironment;
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    if (previousNextAuthUrl === undefined) delete process.env.NEXTAUTH_URL;
    else process.env.NEXTAUTH_URL = previousNextAuthUrl;
    if (previousWebOrigin === undefined) delete process.env.WEB_ORIGIN;
    else process.env.WEB_ORIGIN = previousWebOrigin;
  }
});

test("verifyQueuedLeaseReminderEligibility rejects archived leases or demoted recipients", async () => {
  const basePayload = {
    organizationId: 7,
    recipientId: 2,
    email: "admin@oak.test",
    template: {
      kind: "lease-admin-reminder" as const,
      reminderKind: "start" as const,
      propertyName: "Oak Manor",
      unitLabel: "2B",
      leaseId: 42,
      relevantDate: "2026-07-10",
      remindOn: "2026-07-03",
      leaseUrl: "https://app.parcelis.example/o/oak-mgmt/leases/42",
    },
  };

  const eligiblePrisma = {
    organization: {
      findUnique: async () => ({
        id: 7,
        timeZone: "UTC",
        leaseStartReminderDays: 7,
        leaseExpirationReminderDays: 30,
      }),
    },
    lease: {
      findFirst: async () => ({
        id: 42,
        organizationId: 7,
        status: "scheduled",
        termType: "fixed",
        startsOn: new Date("2026-07-10T00:00:00.000Z"),
        endsOn: new Date("2027-07-09T00:00:00.000Z"),
        continueMonthToMonthAfterEnd: false,
        archivedAt: null,
        renewal: null,
      }),
    },
    organizationMembership: {
      findFirst: async () => ({ user: { email: "admin@oak.test" } }),
    },
  } as unknown as PrismaClient;

  assert.equal(
    await verifyQueuedLeaseReminderEligibility(eligiblePrisma, basePayload, new Date("2026-07-03T10:00:00.000Z")),
    true,
  );

  const demotedPrisma = {
    ...eligiblePrisma,
    organizationMembership: {
      findFirst: async () => null,
    },
  } as unknown as PrismaClient;

  assert.equal(
    await verifyQueuedLeaseReminderEligibility(demotedPrisma, basePayload, new Date("2026-07-03T10:00:00.000Z")),
    false,
  );
});

test("reconcileLeaseReminders skips leases outside the due-date window and syncs due leases", async () => {
  const syncedLeaseIds: number[] = [];
  let capturedWhere: unknown;
  const now = new Date("2026-07-01T12:00:00.000Z");

  const prisma = {
    organization: {
      findUnique: async () => ({
        id: 7,
        timeZone: "UTC",
        leaseStartReminderDays: 7,
        leaseExpirationReminderDays: 30,
      }),
    },
    lease: {
      findMany: async ({ where }: { where: unknown }) => {
        capturedWhere = where;
        return [
          {
            id: 1,
            organizationId: 7,
            status: "scheduled",
            termType: "fixed",
            startsOn: new Date("2026-07-08T00:00:00.000Z"), // remindOn = 2026-07-01 (due now)
            endsOn: new Date("2027-07-07T00:00:00.000Z"),
            continueMonthToMonthAfterEnd: false,
            renewal: null,
            organization: {
              timeZone: "UTC",
              leaseStartReminderDays: 7,
              leaseExpirationReminderDays: 30,
            },
          },
          {
            id: 2,
            organizationId: 7,
            status: "scheduled",
            termType: "fixed",
            startsOn: new Date("2026-11-15T00:00:00.000Z"), // remindOn = 2026-11-08 (months away)
            endsOn: new Date("2027-11-14T00:00:00.000Z"),
            continueMonthToMonthAfterEnd: false,
            renewal: null,
            organization: {
              timeZone: "UTC",
              leaseStartReminderDays: 7,
              leaseExpirationReminderDays: 30,
            },
          },
          {
            id: 3,
            organizationId: 7,
            status: "scheduled",
            termType: "fixed",
            startsOn: new Date("2026-07-21T00:00:00.000Z"), // start remindOn = 2026-07-14 (outside window)
            endsOn: new Date("2026-07-31T00:00:00.000Z"), // expiration remindOn = 2026-07-01 (due now)
            continueMonthToMonthAfterEnd: false,
            renewal: null,
            organization: {
              timeZone: "UTC",
              leaseStartReminderDays: 7,
              leaseExpirationReminderDays: 30,
            },
          },
        ];
      },
      findFirst: async ({ where }: { where: { id: number } }) => {
        syncedLeaseIds.push(where.id);
        return {
          id: where.id,
          organizationId: 7,
          status: "scheduled",
          termType: "fixed",
          startsOn: new Date("2026-07-08T00:00:00.000Z"),
          endsOn: new Date("2027-07-07T00:00:00.000Z"),
          continueMonthToMonthAfterEnd: false,
          archivedAt: null,
          renewal: null,
        };
      },
    },
    outboxEvent: {
      deleteMany: async () => undefined,
      createMany: async () => undefined,
      updateMany: async () => undefined,
    },
  } as unknown as PrismaClient;

  await reconcileLeaseReminders(prisma, now);

  assert.deepEqual(capturedWhere, {
    id: { gt: 0 },
    archivedAt: null,
    OR: [
      {
        status: "scheduled",
        startsOn: { gte: new Date("2026-06-29T12:00:00.000Z"), lte: new Date("2027-07-03T12:00:00.000Z") },
        organization: { leaseStartReminderDays: { not: null } },
      },
      {
        status: { in: ["scheduled", "active", "notice"] },
        termType: "fixed",
        continueMonthToMonthAfterEnd: false,
        renewal: { is: null },
        endsOn: { gte: new Date("2026-06-29T12:00:00.000Z"), lte: new Date("2027-07-03T12:00:00.000Z") },
        organization: { leaseExpirationReminderDays: { not: null } },
      },
    ],
  });
  assert.deepEqual(syncedLeaseIds, [1, 3]);
});

test("formatLeaseReminderSubject bounds long subjects to 300 characters while keeping full names valid", () => {
  const longProperty = "P".repeat(250);
  const longUnit = "U".repeat(120);
  const subject = formatLeaseReminderSubject("expiration", longProperty, longUnit, "2026-07-10");

  assert.equal(subject.length, 300);
  assert.ok(subject.endsWith("…"));

  const parsed = notificationEmailOutboxPayloadSchema.safeParse({
    organizationId: 7,
    recipientId: 2,
    recipientType: "organization_admin",
    email: "admin@oak.test",
    subject,
    body: `Lease #42 for ${longProperty} (Unit ${longUnit}) is scheduled to expire on 2026-07-10.`,
    template: {
      kind: "lease-admin-reminder",
      reminderKind: "expiration",
      propertyName: longProperty,
      unitLabel: longUnit,
      leaseId: 42,
      relevantDate: "2026-07-10",
      remindOn: "2026-07-03",
      leaseUrl: "https://app.parcelis.example/o/oak-mgmt/leases/42",
    },
  });
  assert.equal(parsed.success, true);
});

test("queued reminders enforce their original schedule, delivery window, account email and archive state", async () => {
  const template = {
    kind: "lease-admin-reminder" as const,
    reminderKind: "start" as const,
    propertyName: "Oak",
    unitLabel: "2B",
    leaseId: 42,
    relevantDate: "2026-07-10",
    remindOn: "2026-07-03",
    leaseUrl: "https://example.test/o/oak/leases/42",
  };
  const organization = { id: 7, timeZone: "UTC", leaseStartReminderDays: 7, leaseExpirationReminderDays: 30 };
  const lease = {
    id: 42,
    organizationId: 7,
    status: "scheduled",
    termType: "fixed",
    startsOn: new Date("2026-07-10Z"),
    endsOn: null,
    continueMonthToMonthAfterEnd: false,
    archivedAt: null as Date | null,
    renewal: null,
  };
  let currentEmail = "admin@example.test";
  const prisma = {
    organization: { findUnique: async () => organization },
    lease: { findFirst: async () => lease },
    organizationMembership: {
      findFirst: async ({
        where,
      }: {
        where: {
          organizationId: number;
          userId: number;
          user: { accountStatus: string; email: string };
          role: { in: string[] };
        };
      }) => {
        assert.equal(where.organizationId, 7);
        assert.equal(where.userId, 2);
        assert.deepEqual(where.role.in, ["owner", "administrator"]);
        assert.equal(where.user.accountStatus, "active");
        return { user: { email: currentEmail } };
      },
    },
  } as unknown as PrismaClient;
  const payload = { organizationId: 7, recipientId: 2, email: currentEmail, template };
  const verify = (date: string) => verifyQueuedLeaseReminderEligibility(prisma, payload, new Date(date));
  assert.equal(await verify("2026-07-02T12:00:00Z"), false);
  assert.equal(await verify("2026-07-03T12:00:00Z"), true);
  assert.equal(await verify("2026-07-04T12:00:00Z"), true);
  assert.equal(await verify("2026-07-05T12:00:00Z"), false);
  organization.leaseStartReminderDays = 1;
  assert.equal(await verify("2026-07-03T12:00:00Z"), false);
  assert.equal(await verify("2026-07-09T12:00:00Z"), false);
  organization.leaseStartReminderDays = 7;
  lease.archivedAt = new Date("2026-07-03Z");
  assert.equal(await verify("2026-07-03T12:00:00Z"), false);
  lease.archivedAt = null;
  currentEmail = "new@example.test";
  assert.equal(await verify("2026-07-03T12:00:00Z"), true);
  assert.equal(
    await resolveQueuedLeaseReminderRecipient(prisma, payload, new Date("2026-07-03T12:00:00Z")),
    currentEmail,
  );
});
