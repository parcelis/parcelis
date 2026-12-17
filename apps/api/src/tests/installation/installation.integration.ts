import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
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
      await caller.verifyEmail({ token });
      assert.equal((await restarted.user.findUniqueOrThrow({ where: { id: user.id } })).accountStatus, "active");
      assert.deepEqual(await initializeInstallationIdentity(restarted), identity);
      assert.equal(await restarted.installation.count(), 1);
      assert.equal(await restarted.organization.count(), 1);
    } finally {
      await restarted.$disconnect();
    }
  },
);
