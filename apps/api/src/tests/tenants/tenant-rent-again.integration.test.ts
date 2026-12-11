import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaClient, PrismaPg } from "@parcelis/db";
import { createIsolatedTestSchema } from "../../../../../scripts/outbox-test-database.mjs";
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
      const callerFor = (organizationId = organization.id) =>
        appRouter.createCaller({
          prisma,
          session: { user: { id: user.id, name: user.name, role: "administrator" } },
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
      await assert.rejects(callerFor(other.id).tenants.update({ id: tenant.id, ...details, rentAgain: "NO" }));
      assert.equal(await callerFor(other.id).tenants.byId({ id: tenant.id }), null);
      assert.deepEqual(await callerFor(other.id).tenants.list(), []);
      assert.equal((await prisma.tenant.findUniqueOrThrow({ where: { id: tenant.id } })).rentAgain, "REVIEW");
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
      const migration = await readFile(
        new URL(
          "../../../../../packages/db/prisma/migrations/20261211000000_add_tenant_rent_again/migration.sql",
          import.meta.url,
        ),
        "utf8",
      );
      for (const statement of migration.split(";").filter((statement) => statement.trim()))
        await prisma.$executeRawUnsafe(statement);
      const rows =
        await prisma.$queryRawUnsafe<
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
