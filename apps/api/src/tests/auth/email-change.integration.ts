import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaClient, PrismaPg } from "@parcelis/db";
import { notificationEmailJobSchema } from "@parcelis/jobs";
import {
  createIsolatedTestSchema,
  validateOutboxTestDatabaseUrl,
} from "../../../../../scripts/outbox-test-database.mjs";
import { appRouter } from "../../router/app.router";
import type { Context } from "../../router/context";
import { createPasswordResetToken, hashPassword, hashPasswordResetToken } from "../../modules/auth";
import { resetRateLimits } from "../../modules/login-rate-limit";

const databaseUrl = process.env.INSTALLATION_TEST_DATABASE_URL;
if (databaseUrl) validateOutboxTestDatabaseUrl(databaseUrl, process.env.DATABASE_URL);

test("sign-in email changes are verified and serialized", { skip: !databaseUrl, timeout: 90_000 }, async (t) => {
  const admin = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl! }) });
  const { schema, cleanup } = await createIsolatedTestSchema(admin, databaseUrl!, "email_change_test").catch(
    async (error) => {
      await admin.$disconnect();
      throw error;
    },
  );
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl! }, { schema }) });
  t.after(async () => {
    await prisma.$disconnect();
    try {
      await cleanup();
    } finally {
      await admin.$disconnect();
      resetRateLimits();
    }
  });

  const organization = await prisma.organization.create({ data: { name: "Test", slug: "test" } });
  const password = randomUUID();
  const passwordHash = await hashPassword(password);
  const createCaller = (user: NonNullable<Context["session"]>["user"] | null, database = prisma) =>
    appRouter.createCaller({
      prisma: database,
      req: { headers: {}, ip: user ? `192.0.2.${user.id}` : undefined },
      session: user ? { userId: user.id, user } : null,
      organization: user ? { organizationId: organization.id, role: "administrator", organization } : null,
      transport: "trpc",
      principal: user ? { kind: "user", userId: user.id } : null,
    });
  const createAccount = async (email: string, role: "administrator" | "property_manager" = "property_manager") => {
    const user = await prisma.user.create({
      data: { email, passwordHash, role, defaultOrganizationId: organization.id },
    });
    await prisma.organizationMembership.create({ data: { userId: user.id, organizationId: organization.id } });
    const { auth, users } = createCaller(user);
    return { user, auth, users };
  };
  const currentEmail = async (id: number) =>
    (await prisma.user.findUniqueOrThrow({ where: { id }, select: { email: true } })).email;
  const verificationTokens = async (id: number) => {
    const events = await prisma.outboxEvent.findMany({ orderBy: { id: "asc" } });
    return events.flatMap(({ payload }) => {
      const email = notificationEmailJobSchema.parse(payload);
      if (email.recipientId !== id || email.template?.kind !== "email-change-verification") return [];
      const url = new URL(email.template.url);
      assert.equal(url.pathname, "/confirm-email-change");
      const token = new URLSearchParams(url.hash.slice(1)).get("token");
      assert.ok(token);
      return [token];
    });
  };
  const replacement = (email: string) => ({ email, currentPassword: password });

  await t.test("keeps the old identity and revokes its reset links on confirmation", async () => {
    const account = await createAccount("old@example.test");
    const other = await createAccount("other@example.test");
    const id = account.user.id;
    const resetToken = createPasswordResetToken();
    await prisma.passwordResetToken.create({
      data: { userId: id, tokenHash: hashPasswordResetToken(resetToken), expiresAt: new Date(Date.now() + 60_000) },
    });

    await assert.rejects(account.auth.changeEmail({ ...replacement("new@example.test"), currentPassword: "wrong" }), {
      code: "UNAUTHORIZED",
    });
    const pending = await account.auth.changeEmail(replacement(" NEW@EXAMPLE.TEST "));
    assert.equal(pending.email, "new@example.test");
    assert.equal(await currentEmail(id), "old@example.test");
    assert.equal(await prisma.passwordResetToken.count({ where: { userId: id } }), 1);
    assert.deepEqual(await account.auth.pendingEmailChange(), pending);

    const [token] = await verificationTokens(id);
    assert.ok(token);
    await assert.rejects(account.auth.confirmEmailChange({ token: createPasswordResetToken() }), {
      code: "BAD_REQUEST",
    });
    await assert.rejects(other.auth.confirmEmailChange({ token }), { code: "BAD_REQUEST" });
    await assert.rejects(createCaller(null).auth.confirmEmailChange({ token }), { code: "UNAUTHORIZED" });
    assert.deepEqual(await account.auth.confirmEmailChange({ token }), { email: "new@example.test" });
    assert.equal(await currentEmail(id), "new@example.test");
    assert.equal(await account.auth.pendingEmailChange(), null);
    await assert.rejects(account.auth.confirmEmailChange({ token }), { code: "BAD_REQUEST" });
    await assert.rejects(account.auth.resetPassword({ token: resetToken, password, reenterPassword: password }), {
      code: "BAD_REQUEST",
    });

    const notices = (await prisma.outboxEvent.findMany())
      .map(({ payload }) => notificationEmailJobSchema.parse(payload))
      .filter(({ template }) => template?.kind === "email-change-notice");
    assert.deepEqual(
      notices.map(({ email }) => email),
      ["old@example.test"],
    );
  });

  await t.test("expires, replaces, cancels, and invalidates pending changes after a password change", async () => {
    const { user, auth } = await createAccount("pending@example.test");
    await auth.changeEmail(replacement("expired@example.test"));
    await prisma.pendingEmailChange.update({ where: { userId: user.id }, data: { expiresAt: new Date(0) } });
    const [expired] = await verificationTokens(user.id);
    assert.ok(expired);
    await assert.rejects(auth.confirmEmailChange({ token: expired }), { code: "BAD_REQUEST" });

    await Promise.all([
      auth.changeEmail(replacement("replacement-one@example.test")),
      auth.changeEmail(replacement("replacement-two@example.test")),
    ]);
    const [, replaced, latest] = await verificationTokens(user.id);
    assert.ok(replaced && latest);
    await assert.rejects(auth.confirmEmailChange({ token: replaced }), { code: "BAD_REQUEST" });
    const pending = await auth.pendingEmailChange();
    assert.ok(pending);
    await auth.cancelEmailChange({ revision: pending.revision });
    await assert.rejects(auth.confirmEmailChange({ token: latest }), { code: "BAD_REQUEST" });

    await auth.changeEmail(replacement("password-change@example.test"));
    const [, , , revoked] = await verificationTokens(user.id);
    assert.ok(revoked);
    const newPassword = randomUUID();
    await auth.changePassword({ currentPassword: password, newPassword, reenterPassword: newPassword });
    await assert.rejects(auth.confirmEmailChange({ token: revoked }), { code: "BAD_REQUEST" });
    assert.equal(await currentEmail(user.id), user.email);
  });

  await t.test("allows only one confirmation for a contested normalized address", async () => {
    const first = await createAccount("first@example.test");
    const second = await createAccount("second@example.test");
    const existing = await createAccount("Mixed@Example.test");
    await createAccount("anyAuser@example.test");
    await first.auth.changeEmail(replacement("any_user@example.test"));
    const pending = await first.auth.pendingEmailChange();
    assert.ok(pending);
    await first.auth.cancelEmailChange({ revision: pending.revision });
    await createAccount("Any_User@Example.test");
    await assert.rejects(first.auth.changeEmail(replacement("any_user@example.test")), { code: "CONFLICT" });
    await assert.rejects(first.auth.changeEmail(replacement(existing.user.email.toLowerCase())), { code: "CONFLICT" });

    await first.auth.changeEmail(replacement("allowed@example.test"));
    await second.auth.changeEmail(replacement("Allowed@Example.test"));
    const firstToken = (await verificationTokens(first.user.id)).at(-1);
    const [secondToken] = await verificationTokens(second.user.id);
    assert.ok(firstToken && secondToken);
    const results = await Promise.allSettled([
      first.auth.confirmEmailChange({ token: firstToken }),
      second.auth.confirmEmailChange({ token: secondToken }),
      first.auth.confirmEmailChange({ token: firstToken }),
    ]);
    assert.equal(results.filter(({ status }) => status === "fulfilled").length, 1);
    assert.equal(await prisma.user.count({ where: { email: "allowed@example.test" } }), 1);
    assert.equal(await prisma.pendingEmailChange.count(), 1);
  });

  await t.test(
    "rolls back a password reset if the notice fails and sends one notice when the reset is retried",
    async () => {
      const { user, auth } = await createAccount("reset-notice@example.test");
      await auth.changeEmail(replacement("reset-notice-pending@example.test"));
      await prisma.user.update({ where: { id: user.id }, data: { defaultOrganizationId: null } });
      const token = createPasswordResetToken();
      const reset = await prisma.passwordResetToken.create({
        data: { userId: user.id, tokenHash: hashPasswordResetToken(token), expiresAt: new Date(Date.now() + 60_000) },
      });
      const newPassword = randomUUID();
      const input = { token, password: newPassword, reenterPassword: newPassword };
      const idempotencyKey = `auth.reset-password:notice:${reset.id}`;
      const where = { organizationId_idempotencyKey: { organizationId: organization.id, idempotencyKey } };

      const failingDatabase = prisma.$extends({
        query: {
          notificationDelivery: {
            createMany: async () => {
              throw new Error("Simulated delivery write failure");
            },
          },
        },
      });
      await assert.rejects(createCaller(null, failingDatabase as unknown as typeof prisma).auth.resetPassword(input), {
        message: "Could not record notification email.",
      });
      assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).passwordHash, passwordHash);
      assert.equal((await prisma.passwordResetToken.findUniqueOrThrow({ where: { id: reset.id } })).usedAt, null);
      assert.ok(await auth.pendingEmailChange());
      assert.equal(await prisma.outboxEvent.findUnique({ where }), null);

      const results = await Promise.allSettled([auth.resetPassword(input), auth.resetPassword(input)]);
      assert.equal(results.filter(({ status }) => status === "fulfilled").length, 1);
      assert.equal(await auth.pendingEmailChange(), null);
      const event = await prisma.outboxEvent.findUniqueOrThrow({ where, include: { notificationDelivery: true } });
      const payload = notificationEmailJobSchema.parse(event.payload);
      assert.deepEqual(payload.template, { kind: "password-change-notice" });
      assert.equal(payload.email, user.email);
      assert.equal(event.notificationDelivery?.destination, user.email);
      assert.equal(event.notificationDelivery?.status, "queued");
      assert.equal(event.notificationDelivery?.idempotencyKey, idempotencyKey);
      for (const secret of [newPassword, token, reset.tokenHash]) assert.ok(!JSON.stringify(event).includes(secret));
    },
  );

  await t.test(
    "password resets revoke pending links and successful reauthentication does not reset the send limit",
    async () => {
      const { user, auth } = await createAccount("reset@example.test");
      await auth.changeEmail(replacement("reset-pending@example.test"));
      const [token] = await verificationTokens(user.id);
      assert.ok(token);
      const resetToken = createPasswordResetToken();
      await prisma.passwordResetToken.create({
        data: {
          userId: user.id,
          tokenHash: hashPasswordResetToken(resetToken),
          expiresAt: new Date(Date.now() + 60_000),
        },
      });
      const newPassword = randomUUID();
      await auth.resetPassword({ token: resetToken, password: newPassword, reenterPassword: newPassword });
      await assert.rejects(auth.confirmEmailChange({ token }), { code: "BAD_REQUEST" });

      const input = { email: "reset-replacement@example.test", currentPassword: newPassword };
      for (let index = 0; index < 4; index++) await auth.changeEmail(input);
      await assert.rejects(auth.changeEmail(input), { code: "TOO_MANY_REQUESTS" });
      assert.equal((await verificationTokens(user.id)).length, 5);
    },
  );

  await t.test("administrator profile and user edits cannot change an active account's address", async () => {
    const administrator = await createAccount("admin@example.test", "administrator");
    const account = await createAccount("managed@example.test");
    const input = { id: account.user.id, name: "Managed", phone: null, email: "override@example.test" };
    await assert.rejects(administrator.users.updateProfile(input), { code: "FORBIDDEN" });
    await assert.rejects(administrator.users.update({ ...input, role: account.user.role }), { code: "FORBIDDEN" });
    const renamed = await administrator.users.update({ ...input, email: undefined, role: account.user.role });
    assert.equal(renamed.name, "Managed");
    assert.equal(renamed.email, account.user.email);
  });

  await t.test("only administrators can send reset links to active users in the selected organization", async () => {
    const administrator = await createAccount("reset-admin@example.test", "administrator");
    const account = await createAccount("managed-reset@example.test");
    const pending = await createAccount("pending-reset@example.test");
    await prisma.user.update({ where: { id: pending.user.id }, data: { accountStatus: "pending" } });
    const otherOrganization = await prisma.organization.create({ data: { name: "Other", slug: "other" } });
    const outsideAccount = await prisma.user.create({
      data: { email: "outside-reset@example.test", passwordHash, defaultOrganizationId: otherOrganization.id },
    });
    await prisma.organizationMembership.create({
      data: { userId: outsideAccount.id, organizationId: otherOrganization.id },
    });

    const input = { id: account.user.id };
    await assert.rejects(createCaller(null).users.requestPasswordReset(input), { code: "UNAUTHORIZED" });
    await assert.rejects(account.users.requestPasswordReset(input), { code: "FORBIDDEN" });
    await assert.rejects(administrator.users.requestPasswordReset({ id: outsideAccount.id }), { code: "FORBIDDEN" });
    await assert.rejects(administrator.users.requestPasswordReset({ id: pending.user.id }), { code: "BAD_REQUEST" });
    await prisma.user.update({ where: { id: pending.user.id }, data: { accountStatus: "disabled" } });
    await assert.rejects(administrator.users.requestPasswordReset({ id: pending.user.id }), { code: "BAD_REQUEST" });

    const oldToken = createPasswordResetToken();
    await prisma.passwordResetToken.create({
      data: {
        userId: account.user.id,
        tokenHash: hashPasswordResetToken(oldToken),
        expiresAt: new Date(Date.now() + 60_000),
      },
    });

    for (let attempt = 0; attempt < 5; attempt++) {
      assert.deepEqual(await administrator.users.requestPasswordReset(input), { success: true });
    }
    await assert.rejects(administrator.users.requestPasswordReset(input), { code: "TOO_MANY_REQUESTS" });

    const outbox = (await prisma.outboxEvent.findMany({ orderBy: { id: "asc" } }))
      .map(({ payload }) => notificationEmailJobSchema.parse(payload))
      .filter(({ template }) => template?.kind === "password-reset");
    assert.equal(outbox.length, 5);
    assert.ok(
      outbox.every(({ email, organizationId }) => email === account.user.email && organizationId === organization.id),
    );
    const template = outbox.at(-1)?.template;
    assert.equal(template?.kind, "password-reset");
    const url = new URL(template.url);
    assert.equal(url.searchParams.get("mode"), "reset");
    const token = new URLSearchParams(url.hash.slice(1)).get("token");
    assert.ok(token);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: input })).passwordHash, passwordHash);

    const newPassword = randomUUID();
    const resetInput = { token, password: newPassword, reenterPassword: newPassword };
    await assert.rejects(account.auth.resetPassword({ ...resetInput, token: oldToken }), { code: "BAD_REQUEST" });
    await account.auth.resetPassword(resetInput);
    await assert.rejects(account.auth.resetPassword(resetInput), { code: "BAD_REQUEST" });
  });
});
