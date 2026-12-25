import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { notificationEmailJobSchema } from "@parcelis/jobs";
import { appRouter } from "../../router/app.router";
import { hashPassword, hashPasswordResetToken, verifyPassword } from "../../modules/auth";
import { resetRateLimits } from "../../modules/login-rate-limit";

const fixturePassword = (label: string) => [label, "fixture", randomUUID()].join("-");
const recipient = { id: 7, email: "current@example.test", defaultOrganizationId: 31 };

function createNoticeRecorder() {
  const events: { eventType: string; schemaVersion: number; payload: unknown; idempotencyKey: string }[] = [];
  const deliveries: { destination: string; outboxEventId: number; idempotencyKey: string }[] = [];
  return {
    outboxEvent: {
      createMany: async ({ data }: { data: (typeof events)[number] }) => events.push(data),
      findUniqueOrThrow: async () => ({ id: 42, ...events[0] }),
    },
    notificationDelivery: {
      createMany: async ({ data }: { data: (typeof deliveries)[number] }) => deliveries.push(data),
      findUniqueOrThrow: async () => deliveries[0],
    },
    assertNotice: (expectedKey: RegExp) => {
      assert.equal(events.length, 1);
      const [event] = events;
      assert.ok(event);
      assert.match(event.idempotencyKey, expectedKey);
      const payload = notificationEmailJobSchema.parse(event.payload);
      assert.equal(payload.organizationId, recipient.defaultOrganizationId);
      assert.equal(payload.recipientId, recipient.id);
      assert.equal(payload.email, recipient.email);
      assert.deepEqual(payload.template, { kind: "password-change-notice" });
      assert.equal(deliveries.length, 1);
      const [delivery] = deliveries;
      assert.ok(delivery);
      assert.equal(delivery.destination, recipient.email);
      assert.equal(delivery.outboxEventId, 42);
      assert.equal(delivery.idempotencyKey, event.idempotencyKey);
    },
  };
}

test("the configured public demo account cannot change its password", async (t) => {
  const previousEmail = process.env.DEMO_LOGIN_EMAIL;
  process.env.DEMO_LOGIN_EMAIL = " CURRENT@example.test ";
  t.after(() => {
    if (previousEmail === undefined) delete process.env.DEMO_LOGIN_EMAIL;
    else process.env.DEMO_LOGIN_EMAIL = previousEmail;
  });

  const currentPassword = fixturePassword("demo-current");
  const newPassword = fixturePassword("demo-new");
  const caller = appRouter.createCaller({
    prisma: {
      user: {
        findUnique: async () => ({ email: recipient.email, passwordHash: await hashPassword(currentPassword) }),
      },
    },
    req: { headers: {}, ip: "127.0.0.1" },
    session: { userId: recipient.id, user: { id: recipient.id, email: "stale@example.test" } },
    organization: null,
  } as never);

  await assert.rejects(caller.auth.changePassword({ currentPassword, newPassword, reenterPassword: newPassword }), {
    code: "FORBIDDEN",
  });
});

test("change password records the time used to invalidate existing JWTs", async () => {
  resetRateLimits();
  const currentPassword = fixturePassword("current");
  let update: { where: { id: number }; data: { passwordHash: string; passwordChangedAt: Date } } | undefined;
  const { assertNotice, ...noticeRecorder } = createNoticeRecorder();
  const transaction = {
    ...noticeRecorder,
    $queryRaw: async () => [],
    user: {
      findUnique: async () => ({ email: recipient.email, passwordHash: await hashPassword(currentPassword) }),
      updateManyAndReturn: async (args: typeof update) => {
        update = args;
        return [recipient];
      },
    },
    pendingEmailChange: { deleteMany: async () => ({ count: 1 }) },
  };
  const caller = appRouter.createCaller({
    prisma: {
      ...transaction,
      $transaction: async (callback: (tx: typeof transaction) => Promise<unknown>) => callback(transaction),
    },
    req: { headers: {}, ip: "127.0.0.1" },
    session: { userId: 7, user: { id: 7, email: "stale@example.test" } },
    organization: null,
  } as never);

  const newPassword = fixturePassword("new");

  await caller.auth.changePassword({
    currentPassword,
    newPassword,
    reenterPassword: newPassword,
  });

  assert.equal(update?.where.id, 7);
  assert.ok(update?.data.passwordChangedAt instanceof Date);
  assert.equal(await verifyPassword(update!.data.passwordHash, newPassword), true);
  assertNotice(/^auth\.change-password:notice:7:[a-f0-9-]{36}$/);
});

test("change password requires an organization for the security notice", async () => {
  const currentPassword = fixturePassword("current-no-org");
  const recipientWithoutOrganization = { id: 7, email: "orphaned@example.test", defaultOrganizationId: null };
  const transaction = {
    $queryRaw: async () => [],
    user: {
      findUnique: async () => ({
        email: recipientWithoutOrganization.email,
        passwordHash: await hashPassword(currentPassword),
      }),
      updateManyAndReturn: async () => [recipientWithoutOrganization],
    },
    organizationMembership: { findFirst: async () => null },
    pendingEmailChange: { deleteMany: async () => ({ count: 1 }) },
  };
  const caller = appRouter.createCaller({
    prisma: {
      ...transaction,
      $transaction: async (callback: (tx: typeof transaction) => Promise<unknown>) => callback(transaction),
    },
    req: { headers: {}, ip: "127.0.0.1" },
    session: { userId: 7, user: { id: 7, email: "orphaned@example.test" } },
    organization: null,
  } as never);

  const newPassword = fixturePassword("new-no-org");
  await assert.rejects(caller.auth.changePassword({ currentPassword, newPassword, reenterPassword: newPassword }), {
    code: "PRECONDITION_FAILED",
  });
});

test("reset password records the time used to invalidate existing JWTs", async () => {
  const token = "A".repeat(43);
  let passwordUpdate: { passwordHash: string; passwordChangedAt: Date } | undefined;
  let tokenUsedAt: Date | undefined;
  const { assertNotice, ...noticeRecorder } = createNoticeRecorder();
  const transaction = {
    ...noticeRecorder,
    $queryRaw: async () => [],
    pendingEmailChange: { deleteMany: async () => ({ count: 1 }) },
    passwordResetToken: {
      updateMany: async ({
        where,
        data,
      }: {
        where: { id: number; usedAt: null; expiresAt: { gt: Date } };
        data: { usedAt: Date };
      }) => {
        assert.equal(where.id, 12);
        assert.equal(where.usedAt, null);
        assert.ok(where.expiresAt.gt instanceof Date);
        tokenUsedAt = data.usedAt;
        return { count: 1 };
      },
    },
    user: {
      updateManyAndReturn: async ({ data }: { data: typeof passwordUpdate }) => {
        passwordUpdate = data;
        return [recipient];
      },
    },
  };
  const caller = appRouter.createCaller({
    prisma: {
      passwordResetToken: {
        findUnique: async ({ where }: { where: { tokenHash: string } }) => {
          assert.equal(where.tokenHash, hashPasswordResetToken(token));
          return {
            id: 12,
            userId: 7,
            expiresAt: new Date(Date.now() + 60_000),
            usedAt: null,
            user: { accountStatus: "active" },
          };
        },
      },
      $transaction: async (callback: (tx: typeof transaction) => Promise<unknown>) => callback(transaction),
    },
    req: { headers: {} },
    session: null,
    organization: null,
  } as never);

  const resetPassword = fixturePassword("reset");

  await caller.auth.resetPassword({
    token,
    password: resetPassword,
    reenterPassword: resetPassword,
  });

  assert.ok(tokenUsedAt instanceof Date);
  assert.equal(passwordUpdate?.passwordChangedAt, tokenUsedAt);
  assert.equal(await verifyPassword(passwordUpdate!.passwordHash, resetPassword), true);
  assertNotice(/^auth\.reset-password:notice:12$/);
});

test("reset password requires an organization for the security notice", async () => {
  const token = "B".repeat(43);
  const recipientWithoutOrganization = { id: 7, email: "orphaned@example.test", defaultOrganizationId: null };
  const transaction = {
    $queryRaw: async () => [],
    organizationMembership: { findFirst: async () => null },
    pendingEmailChange: { deleteMany: async () => ({ count: 1 }) },
    passwordResetToken: {
      updateMany: async () => ({ count: 1 }),
    },
    user: {
      updateManyAndReturn: async () => [recipientWithoutOrganization],
    },
  };
  const caller = appRouter.createCaller({
    prisma: {
      passwordResetToken: {
        findUnique: async ({ where }: { where: { tokenHash: string } }) => {
          assert.equal(where.tokenHash, hashPasswordResetToken(token));
          return {
            id: 12,
            userId: 7,
            expiresAt: new Date(Date.now() + 60_000),
            usedAt: null,
            user: { accountStatus: "active" },
          };
        },
      },
      $transaction: async (callback: (tx: typeof transaction) => Promise<unknown>) => callback(transaction),
    },
    req: { headers: {} },
    session: null,
    organization: null,
  } as never);

  const resetPassword = fixturePassword("reset-no-org");
  await assert.rejects(caller.auth.resetPassword({ token, password: resetPassword, reenterPassword: resetPassword }), {
    code: "PRECONDITION_FAILED",
  });
});
