import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaClient, PrismaPg } from "@parcelis/db";
import { createIsolatedTestSchema } from "../../../../../scripts/outbox-test-database.mjs";
import { createTestSessionCookie } from "../auth/session-cookie";
import { appRouter } from "../../router/app.router";
import type { Context } from "../../router/context";
import { handleRestRequest } from "../../router/rest-handler";

const databaseUrl = process.env.UNIT_LIFECYCLE_INTEGRATION_TEST === "1" ? process.env.DATABASE_URL : undefined;
if (databaseUrl && !["localhost", "127.0.0.1"].includes(new URL(databaseUrl).hostname)) {
  throw new Error("Unit lifecycle integration tests require local PostgreSQL.");
}

test(
  "unit lifecycle preserves history and enforces API boundaries",
  { skip: !databaseUrl, timeout: 60_000 },
  async (t) => {
    const admin = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl! }) });
    const isolated = await createIsolatedTestSchema(admin, databaseUrl!, "unit_lifecycle_test").catch(async (error) => {
      await admin.$disconnect();
      throw error;
    });
    const url = new URL(databaseUrl!);
    url.searchParams.set("options", `-c search_path=${isolated.schema}`);
    const prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: url.href }, { schema: isolated.schema }),
    });
    try {
      const organization = await prisma.organization.create({ data: { name: "Units", slug: isolated.schema } });
      const other = await prisma.organization.create({ data: { name: "Other", slug: `${isolated.schema}_other` } });
      const user = await prisma.user.create({
        data: {
          email: "unit-test@example.test",
          passwordHash: "unused",
          role: "administrator",
          defaultOrganizationId: organization.id,
          organizationMemberships: { create: { organizationId: organization.id, role: "owner" } },
        },
      });
      const property = await prisma.property.create({
        data: {
          organizationId: organization.id,
          name: "History House",
          line1: "1 Test Street",
          city: "Test",
          region: "IL",
          postalCode: "60000",
          unitCount: 2,
        },
      });
      const unit = await prisma.unit.create({ data: { propertyId: property.id, name: "1A", marketRateCents: 10000 } });
      const activeUnit = await prisma.unit.create({
        data: { propertyId: property.id, name: "2B", marketRateCents: 10000 },
      });
      const tenant = await prisma.tenant.create({
        data: { organizationId: organization.id, firstName: "Test", lastName: "Tenant", email: "tenant@example.test" },
      });
      const lease = await prisma.lease.create({
        data: { organizationId: organization.id, propertyId: property.id, unitId: unit.id, status: "active" },
      });
      await prisma.leaseTenant.create({
        data: { organizationId: organization.id, leaseId: lease.id, tenantId: tenant.id },
      });
      const invoice = await prisma.invoice.create({
        data: {
          organizationId: organization.id,
          propertyId: property.id,
          leaseId: lease.id,
          tenantId: tenant.id,
          dueOn: new Date("2027-01-01"),
          periodStartsOn: new Date("2027-01-01"),
          periodEndsOn: new Date("2027-01-31"),
          amountCents: 10000,
          balanceCents: 7000,
        },
      });
      const note = await prisma.note.create({ data: { unitId: unit.id, body: "Retain this note" } });
      const ticket = await prisma.maintenanceTicket.create({
        data: {
          organizationId: organization.id,
          propertyId: property.id,
          title: "Repair",
          units: { create: { unitId: unit.id } },
        },
      });
      const callerFor = (organizationId = organization.id, role = "administrator") =>
        appRouter.createCaller({
          prisma,
          session: { user: { id: user.id, name: "Test", role } },
          organization: { organizationId },
        } as unknown as Context);
      const caller = callerFor();
      const cookie = await createTestSessionCookie(String(user.id));
      const rest = (path: string, method = "GET") =>
        handleRestRequest(
          prisma,
          new Request(`http://localhost/api/v1${path}`, {
            method,
            headers: { cookie, "content-type": "application/json" },
            ...(method === "POST" ? { body: "{}" } : {}),
          }),
        );

      await t.test("archive and restore are idempotent through tRPC and REST", async () => {
        const archived = await caller.units.archive({ id: unit.id });
        assert.ok(archived.archivedAt);
        assert.deepEqual((await caller.units.archive({ id: unit.id })).archivedAt, archived.archivedAt);
        assert.equal((await caller.units.reactivate({ id: unit.id })).archivedAt, null);
        assert.equal((await caller.units.reactivate({ id: unit.id })).archivedAt, null);
        for (const action of ["archive", "reactivate"] as const) {
          const first = await rest(`/units/${unit.id}/${action}`, "POST");
          assert.equal(first.status, 200);
          const result = await first.json();
          const second = await rest(`/units/${unit.id}/${action}`, "POST");
          assert.equal(second.status, 200);
          assert.deepEqual((await second.json()).data.archivedAt, result.data.archivedAt);
        }
      });
      await caller.units.archive({ id: unit.id });
      await t.test("unit filters exclude archived units by default through both transports", async () => {
        for (const [archived, expected] of [
          [undefined, [activeUnit.id]],
          ["archived", [unit.id]],
          ["all", [unit.id, activeUnit.id]],
        ] as const) {
          const listed = await caller.units.list({ propertyId: property.id, ...(archived ? { archived } : {}) });
          assert.deepEqual(listed.map((item) => item.id).sort(), [...expected].sort());
          const response = await rest(`/units?propertyId=${property.id}${archived ? `&archived=${archived}` : ""}`);
          assert.equal(response.status, 200);
          assert.deepEqual(
            (await response.json()).data.map((item: { id: number }) => item.id).sort(),
            [...expected].sort(),
          );
        }
      });
      await t.test("another organization cannot change unit lifecycle", async () => {
        for (const action of ["archive", "reactivate"] as const) {
          await assert.rejects(callerFor(other.id).units[action]({ id: unit.id }), { code: "NOT_FOUND" });
        }
        const foreignUser = await prisma.user.create({
          data: {
            email: "foreign@example.test",
            passwordHash: "unused",
            role: "administrator",
            defaultOrganizationId: other.id,
            organizationMemberships: { create: { organizationId: other.id, role: "owner" } },
          },
        });
        for (const action of ["archive", "reactivate"]) {
          const response = await handleRestRequest(
            prisma,
            new Request(`http://localhost/api/v1/units/${unit.id}/${action}`, {
              method: "POST",
              headers: {
                cookie: await createTestSessionCookie(String(foreignUser.id)),
                "content-type": "application/json",
              },
              body: "{}",
            }),
          );
          assert.equal(response.status, 404);
        }
        assert.ok((await prisma.unit.findUniqueOrThrow({ where: { id: unit.id } })).archivedAt);
      });
      await t.test("REST denies users without units.archive permission", async () => {
        await prisma.user.update({ where: { id: user.id }, data: { role: "property_manager" } });
        for (const action of ["archive", "reactivate"])
          assert.equal((await rest(`/units/${unit.id}/${action}`, "POST")).status, 403);
        await prisma.user.update({ where: { id: user.id }, data: { role: "administrator" } });
      });
      await t.test("archive retains history and blocks hard deletion and new lease drafts", async () => {
        assert.deepEqual(await prisma.lease.findUniqueOrThrow({ where: { id: lease.id } }), lease);
        assert.deepEqual(await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } }), invoice);
        assert.deepEqual(await prisma.note.findUniqueOrThrow({ where: { id: note.id } }), note);
        assert.deepEqual(await prisma.maintenanceTicket.findUniqueOrThrow({ where: { id: ticket.id } }), ticket);
        assert.ok(await prisma.maintenanceTicketUnit.findFirst({ where: { ticketId: ticket.id, unitId: unit.id } }));
        await assert.rejects(caller.units.delete({ id: unit.id }), { code: "CONFLICT" });
        await assert.rejects(
          caller.leases.createDraft({ leaseDraftKey: randomUUID(), propertyId: property.id, unitId: unit.id }),
          { code: "BAD_REQUEST" },
        );
        await caller.units.reactivate({ id: unit.id });
        const draft = await caller.leases.createDraft({
          leaseDraftKey: randomUUID(),
          propertyId: property.id,
          unitId: unit.id,
        });
        assert.equal(draft.unitId, unit.id);
      });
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
