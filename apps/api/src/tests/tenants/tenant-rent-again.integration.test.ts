import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Prisma, PrismaClient, PrismaPg } from "@parcelis/db";
import { createIsolatedTestSchema } from "../../../../../scripts/outbox-test-database.mjs";
import { TRPCError } from "@trpc/server";
import { appRouter } from "../../router/app.router";
import type { Context } from "../../router/context";

const databaseUrl = process.env.TENANT_RENT_AGAIN_INTEGRATION_TEST === "1" ? process.env.DATABASE_URL : undefined;
if (databaseUrl && !["localhost", "127.0.0.1"].includes(new URL(databaseUrl).hostname)) {
  throw new Error("Tenant re-rental integration tests require local PostgreSQL.");
}
const details = {
  firstName: "Jane",
  lastName: "Doe",
  email: "jane@example.test",
  accountStatus: "invitation_pending" as const,
  insuranceStatus: "not_on_file" as const,
};

test(
  "re-rental assessments persist, default to unset, and respect organization boundaries",
  { skip: !databaseUrl, timeout: 60_000 },
  async () => {
    const admin = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl! }) });
    const isolated = await createIsolatedTestSchema(admin, databaseUrl!, "tenant_rent_again_test").catch(
      async (error) => {
        await admin.$disconnect();
        throw error;
      },
    );
    const url = new URL(databaseUrl!);
    url.searchParams.set("options", `-c search_path=${isolated.schema}`);
    const prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: url.href }, { schema: isolated.schema }),
    });
    try {
      const organization = await prisma.organization.create({
        data: { name: "Assessment test", slug: isolated.schema },
      });
      const other = await prisma.organization.create({ data: { name: "Other", slug: `${isolated.schema}_other` } });
      const user = await prisma.user.create({
        data: { name: "Staff author", email: "staff@example.test", passwordHash: "unused", role: "administrator" },
      });
      const callerFor = (organizationId = organization.id, client: unknown = prisma, author = user) =>
        appRouter.createCaller({
          prisma: client,
          session: { user: { id: author.id, name: author.name, role: "administrator" } },
          organization: { organizationId, organization: { timeZone: "UTC" } },
        } as unknown as Context);
      const caller = callerFor();
      const tenant = await caller.tenants.create(details);
      for (const field of [
        "rentAgain",
        "rentAgainReason",
        "rentAgainChangedAt",
        "rentAgainChangedById",
        "rentAgainChangedByName",
      ] as const)
        assert.equal(tenant[field], null);
      for (const rentAgain of ["YES", "NO", "REVIEW"] as const) {
        await caller.tenants.update({
          id: tenant.id,
          ...details,
          rentAgain,
          rentAgainReason: rentAgain === "REVIEW" ? "Check references" : undefined,
        });
        const stored = await caller.tenants.byId({ id: tenant.id });
        assert.equal(stored?.rentAgain, rentAgain);
        assert.equal(stored?.rentAgainChangedById, user.id);
        assert.equal(stored?.rentAgainChangedByName, user.name);
        assert.ok(stored?.rentAgainChangedAt);
      }
      const before = await prisma.tenant.findUniqueOrThrow({ where: { id: tenant.id } });
      await caller.tenants.update({ id: tenant.id, ...details, phone: "555-0100" });
      const updated = await prisma.tenant.findUniqueOrThrow({ where: { id: tenant.id } });
      assert.equal(updated.rentAgain, before.rentAgain);
      assert.equal(updated.rentAgainReason, before.rentAgainReason);
      assert.deepEqual(updated.rentAgainChangedAt, before.rentAgainChangedAt);
      await assert.rejects(
        callerFor(other.id).tenants.update({ id: tenant.id, ...details, rentAgain: "NO" }),
        (error: unknown) => {
          assert.ok(error instanceof TRPCError);
          assert.ok(error.cause instanceof Prisma.PrismaClientKnownRequestError);
          assert.equal(error.cause.code, "P2025");
          return true;
        },
      );
      assert.equal(await callerFor(other.id).tenants.byId({ id: tenant.id }), null);
      assert.deepEqual(await callerFor(other.id).tenants.list(), []);
      assert.equal((await prisma.tenant.findUniqueOrThrow({ where: { id: tenant.id } })).rentAgain, "REVIEW");
      const raceTenant = await caller.tenants.create({ ...details, email: "concurrent@example.test" });
      const otherAuthor = await prisma.user.create({
        data: { name: "Other staff", email: "other-staff@example.test", passwordHash: "unused", role: "administrator" },
      });
      let releaseReads!: () => void;
      let rejectReads!: (error: Error) => void;
      const bothRead = new Promise<void>((resolve, reject) => {
        releaseReads = resolve;
        rejectReads = reject;
      });
      const timer = setTimeout(() => rejectReads(new Error("Concurrent tenant reads did not overlap")), 5000);
      let reads = 0;
      const synchronized = prisma.$extends({
        query: {
          tenant: {
            async findFirstOrThrow({ args, query }) {
              const row = await query(args);
              if (++reads === 2) releaseReads();
              await bothRead;
              return row;
            },
          },
        },
      });
      try {
        const outcomes = await Promise.allSettled([
          callerFor(organization.id, synchronized).tenants.update({
            id: raceTenant.id,
            ...details,
            email: raceTenant.email,
            rentAgain: "YES",
            rentAgainReason: "First assessment",
          }),
          callerFor(organization.id, synchronized, otherAuthor).tenants.update({
            id: raceTenant.id,
            ...details,
            email: raceTenant.email,
            rentAgain: "NO",
            rentAgainReason: "Second assessment",
          }),
        ]);
        const succeeded = outcomes.filter((outcome) => outcome.status === "fulfilled");
        const failed = outcomes.filter((outcome) => outcome.status === "rejected");
        assert.equal(succeeded.length, 1);
        assert.equal(failed.length, 1);
        const failure = failed[0];
        const success = succeeded[0];
        assert.ok(failure);
        assert.ok(success);
        assert.ok(failure.reason instanceof TRPCError);
        assert.equal(failure.reason.code, "CONFLICT");
        assert.match(failure.reason.message, /refresh and try again/);
        const saved = await prisma.tenant.findUniqueOrThrow({ where: { id: raceTenant.id } });
        const winner = success.value;
        assert.equal(saved.rentAgain, winner.rentAgain);
        assert.equal(saved.rentAgainReason, winner.rentAgainReason);
        assert.equal(saved.rentAgainChangedById, winner.rentAgainChangedById);
        assert.equal(saved.rentAgainChangedByName, winner.rentAgainChangedByName);
        assert.deepEqual(saved.rentAgainChangedAt, winner.rentAgainChangedAt);
        const expectedAuthor = saved.rentAgain === "YES" ? user : otherAuthor;
        assert.equal(saved.rentAgainChangedById, expectedAuthor.id);
        assert.equal(saved.rentAgainChangedByName, expectedAuthor.name);
        assert.equal(saved.rentAgainReason, saved.rentAgain === "YES" ? "First assessment" : "Second assessment");
      } finally {
        clearTimeout(timer);
      }
      await prisma.user.delete({ where: { id: user.id } });
      const retained = await prisma.tenant.findUniqueOrThrow({ where: { id: tenant.id } });
      assert.equal(retained.rentAgainChangedById, null);
      assert.equal(retained.rentAgainChangedByName, user.name);
      assert.deepEqual(retained.rentAgainChangedAt, before.rentAgainChangedAt);
    } finally {
      await prisma.$disconnect();
      try {
        await isolated.cleanup();
      } finally {
        await admin.$disconnect();
      }
    }
  },
);

test(
  "migration leaves existing tenants unset and preserves their data",
  { skip: !databaseUrl, timeout: 60_000 },
  async () => {
    const schema = `rent_again_migration_${randomUUID().replaceAll("-", "")}`;
    const admin = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl! }) });
    let prisma: PrismaClient | undefined;
    try {
      await admin.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
      const url = new URL(databaseUrl!);
      url.searchParams.set("options", `-c search_path=${schema}`);
      prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.href }, { schema }) });
      // Only the existing columns required by this additive migration are needed here.
      await prisma.$executeRawUnsafe('CREATE TABLE "User" ("id" INTEGER PRIMARY KEY)');
      await prisma.$executeRawUnsafe('CREATE TABLE "Tenant" ("id" INTEGER PRIMARY KEY, "firstName" TEXT NOT NULL)');
      await prisma.$executeRawUnsafe('INSERT INTO "Tenant" ("id", "firstName") VALUES (1, \'Existing tenant\')');
      for (const name of ["20261211000000_add_tenant_rent_again", "20261211010000_enforce_tenant_rent_again_reason"]) {
        const migration = await readFile(
          new URL(`../../../../../packages/db/prisma/migrations/${name}/migration.sql`, import.meta.url),
          "utf8",
        );
        for (const statement of migration.split(";").filter((statement) => statement.trim()))
          await prisma.$executeRawUnsafe(statement);
      }
      const rows = await prisma.$queryRawUnsafe<
        Array<{
          id: number;
          firstName: string;
          rentAgain: string | null;
          rentAgainReason: string | null;
          rentAgainChangedAt: Date | null;
          rentAgainChangedById: number | null;
          rentAgainChangedByName: string | null;
        }>
      >('SELECT * FROM "Tenant"');
      assert.deepEqual(rows, [
        {
          id: 1,
          firstName: "Existing tenant",
          rentAgain: null,
          rentAgainReason: null,
          rentAgainChangedAt: null,
          rentAgainChangedById: null,
          rentAgainChangedByName: null,
        },
      ]);
      const indexes = await prisma.$queryRawUnsafe<Array<{ indexname: string }>>(
        `SELECT indexname FROM pg_indexes WHERE schemaname = $1 AND tablename = 'Tenant'`,
        schema,
      );
      assert.ok(indexes.some((index) => index.indexname === "Tenant_rentAgainChangedById_idx"));
      for (const reason of [null, "", " ", "\t\n\r\v\f", "\u00a0\u1680\u2003\u2028\u202f\u205f\u3000\ufeff"]) {
        await assert.rejects(
          prisma.$executeRawUnsafe(
            `UPDATE "Tenant" SET "rentAgain" = 'REVIEW', "rentAgainReason" = $1 WHERE "id" = 1`,
            reason,
          ),
          (error: unknown) => {
            assert.ok(error instanceof Prisma.PrismaClientKnownRequestError);
            assert.match(error.message, /Tenant_review_requires_reason/);
            return true;
          },
        );
      }
      await prisma.$executeRawUnsafe(
        `UPDATE "Tenant" SET "rentAgain" = 'REVIEW', "rentAgainReason" = 'Valid reason' WHERE "id" = 1`,
      );
      await prisma.$executeRawUnsafe(`UPDATE "Tenant" SET "rentAgain" = NULL, "rentAgainReason" = NULL WHERE "id" = 1`);
    } finally {
      await prisma?.$disconnect();
      try {
        await admin.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      } finally {
        await admin.$disconnect();
      }
    }
  },
);
