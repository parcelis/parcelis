import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { initializeInstallationIdentity, PrismaClient, PrismaPg, provisionSeedOrganization } from "@parcelis/db";
import { notificationEmailJobSchema } from "@parcelis/jobs";
import {
  createIsolatedTestSchema,
  validateOutboxTestDatabaseUrl,
} from "../../../../../scripts/outbox-test-database.mjs";
import { authRouter } from "../../router/auth.router";
import type { Context } from "../../router/context";
import { resetRateLimits } from "../../modules/login-rate-limit";

const databaseUrl = process.env.INSTALLATION_TEST_DATABASE_URL;
if (databaseUrl) validateOutboxTestDatabaseUrl(databaseUrl, process.env.DATABASE_URL);

test(
  "a new installation allows one concurrent setup and preserves its identity across clients",
  {
    skip: !databaseUrl,
    timeout: 90_000,
  },
  async (t) => {
    resetRateLimits();
    const admin = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl! }) });
    const isolated = await createIsolatedTestSchema(admin, databaseUrl!, "installation_test").catch(async (error) => {
      await admin.$disconnect();
      throw error;
    });
    const connect = () =>
      new PrismaClient({
        adapter: new PrismaPg({ connectionString: databaseUrl! }, { schema: isolated.schema }),
      });
    const first = connect();
    const second = connect();
    t.after(async () => {
      await Promise.all([first.$disconnect(), second.$disconnect()]);
      try {
        await isolated.cleanup();
      } finally {
        await admin.$disconnect();
        resetRateLimits();
      }
    });
    const createCaller = (prisma: PrismaClient) =>
      authRouter.createCaller({ prisma, req: { headers: {}, ip: "127.0.0.1" } } as Context);
    const register = (prisma: PrismaClient, email: string) =>
      createCaller(prisma).register({ email, password: randomUUID() });
    const organization =
      (await first.organization.findUnique({ where: { slug: "default" } })) ??
      (await first.organization.create({
        data: { name: "Default organization", slug: "default", seedKey: "parcelis-setup" },
      }));
    const identity = await initializeInstallationIdentity(first);
    assert.equal(await first.organization.count(), 1);
    assert.equal(await first.user.count(), 0);
    assert.deepEqual(await createCaller(first).setupStatus(), { available: true });

    const failing = first.$extends({
      query: {
        organizationMembership: {
          async create({ args, query }) {
            await query(args);
            throw new Error("Setup failed");
          },
        },
      },
    });
    await assert.rejects(register(failing as unknown as PrismaClient, "failed-setup@example.test"), /Setup failed/);
    assert.equal(await first.user.count(), 0);
    assert.deepEqual(await first.organization.findFirst(), organization);
    assert.equal(await first.outboxEvent.count(), 0);
    assert.deepEqual(await createCaller(first).setupStatus(), { available: true });

    let releaseSetupReads!: () => void;
    const setupReads = new Promise<void>((resolve) => {
      releaseSetupReads = resolve;
    });
    let setupReadsRemaining = 2;
    const synchronizeSetupRead = (prisma: PrismaClient) => {
      let isPreflightRead = true;
      return prisma.$extends({
        query: {
          user: {
            async findMany({ args, query }) {
              const users = await query(args);
              if (isPreflightRead) {
                isPreflightRead = false;
                return users;
              }
              // This is the final setup read before registration can write.
              setupReadsRemaining -= 1;
              if (setupReadsRemaining === 0) releaseSetupReads();
              await setupReads;
              return users;
            },
          },
        },
      }) as unknown as PrismaClient;
    };
    const accounts = await Promise.allSettled([
      register(synchronizeSetupRead(first), "first-account@example.test"),
      register(synchronizeSetupRead(second), "second-account@example.test"),
    ]);
    const [success] = accounts.filter((result) => result.status === "fulfilled");
    const [failure] = accounts.filter((result) => result.status === "rejected");
    assert.equal(setupReadsRemaining, 0);
    assert.ok(success && failure);
    assert.equal(failure.reason.code, "CONFLICT");
    assert.equal(await first.user.count(), 1);
    assert.equal(await first.organization.count(), 1);
    assert.equal(await first.installation.count(), 1);
    const user = await first.user.findUniqueOrThrow({ where: { id: success.value.user.id } });
    assert.equal(user.role, "administrator");
    assert.equal(user.accountStatus, "pending");
    assert.equal(user.defaultOrganizationId, organization.id);
    assert.equal(success.value.user.organizationId, organization.id);
    assert.equal((await first.organizationMembership.findFirstOrThrow()).role, "owner");
    assert.equal(await first.outboxEvent.count(), 1);
    assert.match(identity.installationId, /^[0-9a-f-]{36}$/);
    assert.ok(!JSON.stringify(accounts).includes(identity.installationId));
    assert.deepEqual(await initializeInstallationIdentity(second), identity);

    const restarted = connect();
    try {
      const caller = createCaller(restarted);
      assert.deepEqual(await caller.setupStatus(), { available: false });
      await assert.rejects(register(restarted, "later-account@example.test"), { code: "CONFLICT" });
      for (const administratorEmail of [user.email, "seed-admin@example.test"]) {
        await assert.rejects(
          provisionSeedOrganization(restarted, {
            administratorEmail,
            administratorPasswordHash: user.passwordHash,
            organizationName: "Seed organization",
          }),
          /Seed data requires a seed-managed installation/,
        );
      }
      assert.equal(await restarted.user.count(), 1);
      assert.deepEqual(await restarted.user.findUniqueOrThrow({ where: { id: user.id } }), user);
      assert.equal((await restarted.organization.findUniqueOrThrow({ where: { id: organization.id } })).seedKey, null);
      assert.equal(await restarted.outboxEvent.count(), 1);
      const email = notificationEmailJobSchema.parse((await restarted.outboxEvent.findFirstOrThrow()).payload);
      assert.equal(email.email, user.email);
      assert.ok(email.template?.kind === "account-verification");
      const token = new URLSearchParams(new URL(email.template.url).hash.slice(1)).get("token");
      assert.ok(token);

      const correctedEmail = "corrected-admin@example.test";
      const recoveryScript = fileURLToPath(
        new URL("../../../../../packages/db/prisma/recover-setup-email.mjs", import.meta.url),
      );
      const recoveryUrl = new URL(databaseUrl!);
      recoveryUrl.searchParams.set("schema", isolated.schema);
      const recover = (currentEmail: string, replacementEmail: string) =>
        promisify(execFile)(process.execPath, [recoveryScript, currentEmail, replacementEmail], {
          env: { ...process.env, DATABASE_URL: recoveryUrl.href },
        });
      await assert.rejects(recover("different@example.test", correctedEmail), /No pending browser setup matches/);
      await recover(user.email, correctedEmail);
      const correctedUser = await restarted.user.findUniqueOrThrow({ where: { id: user.id } });
      assert.equal(correctedUser.email, correctedEmail);
      assert.equal(correctedUser.accountStatus, "pending");
      assert.equal(correctedUser.passwordHash, user.passwordHash);
      assert.equal(correctedUser.defaultOrganizationId, organization.id);
      assert.equal((await restarted.organizationMembership.findFirstOrThrow()).role, "owner");
      assert.deepEqual(await caller.setupStatus(), { available: false });
      await assert.rejects(caller.verifyEmail({ token }), { code: "BAD_REQUEST" });

      await caller.requestEmailVerification({ email: correctedEmail });
      const resendKey = { startsWith: `auth.request-email-verification:${user.id}:` };
      let resend = await restarted.outboxEvent.findFirst({ where: { idempotencyKey: resendKey } });
      for (let attempt = 0; !resend && attempt < 100; attempt++) {
        await setTimeout(20);
        resend = await restarted.outboxEvent.findFirst({ where: { idempotencyKey: resendKey } });
      }
      assert.ok(resend);
      const correctedDelivery = notificationEmailJobSchema.parse(resend.payload);
      assert.equal(correctedDelivery.email, correctedEmail);
      assert.ok(correctedDelivery.template?.kind === "account-verification");
      const newToken = new URLSearchParams(new URL(correctedDelivery.template.url).hash.slice(1)).get("token");
      assert.ok(newToken);
      await caller.verifyEmail({ token: newToken });
      assert.equal((await restarted.user.findUniqueOrThrow({ where: { id: user.id } })).accountStatus, "active");
      await assert.rejects(recover(correctedEmail, user.email), /No pending browser setup matches/);
      assert.deepEqual(await initializeInstallationIdentity(restarted), identity);
      assert.equal(await restarted.installation.count(), 1);
      assert.equal(await restarted.organization.count(), 1);
    } finally {
      await restarted.$disconnect();
    }
  },
);
