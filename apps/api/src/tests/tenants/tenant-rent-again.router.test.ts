import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "@parcelis/db";
import { TRPCError } from "@trpc/server";
import { updateTenantInputSchema, rentAgainValues } from "@parcelis/schemas";
import { appRouter } from "../../router/app.router";
import type { Context } from "../../router/context";

const details = {
  firstName: "Jane",
  lastName: "Doe",
  email: "jane@example.test",
  accountStatus: "invitation_pending" as const,
  insuranceStatus: "not_on_file" as const,
};
function harness({ denied = false, denyView = false, foreign = false, conflict = false } = {}) {
  const stored = {
    id: 42,
    organizationId: foreign ? 8 : 7,
    ...details,
    imageObjectKey: null,
    archivedAt: null,
    legacyNotes: null,
    legacyNoteId: null,
    emergencyContacts: [],
    leases: [],
    rentAgain: null as "YES" | "NO" | "REVIEW" | null,
    rentAgainReason: null as string | null,
    rentAgainChangedById: null as number | null,
    rentAgainChangedByName: null as string | null,
    rentAgainChangedAt: null as Date | null,
  };
  let writes = 0;
  let lookupWhere: Record<string, unknown> | undefined;
  const checkScope = (where: Record<string, unknown>) => {
    if (where.organizationId !== undefined && where.organizationId !== stored.organizationId)
      throw new Prisma.PrismaClientKnownRequestError("Not found", {
        code: "P2025",
        clientVersion: Prisma.prismaVersion.client,
      });
  };
  const database = {
    rolePermission: {
      findUnique: async () => ({ canView: !denyView, canEdit: !denied }),
      findMany: async () => [{ resource: "tenants", canView: !denyView, canEdit: !denied }],
    },
    tenant: {
      findFirstOrThrow: async ({ where }: { where: Record<string, unknown> }) => {
        lookupWhere = where;
        checkScope(where);
        return { ...stored };
      },
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        checkScope(where);
        return { ...stored };
      },
      findMany: async ({ where }: { where: Record<string, unknown> }) => {
        checkScope(where);
        return [{ ...stored }];
      },
      update: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        checkScope(where);
        writes++;
        Object.assign(stored, data);
        return { ...stored };
      },
    },
  };
  const prisma = {
    ...database,
    $transaction: async (callback: (tx: typeof database) => Promise<unknown>, options: unknown) => {
      assert.deepEqual(options, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      if (conflict)
        throw new Prisma.PrismaClientKnownRequestError("Serialization failure", {
          code: "P2034",
          clientVersion: Prisma.prismaVersion.client,
        });
      return callback(database);
    },
  };
  const caller = appRouter.createCaller({
    prisma,
    session: { user: { id: 3, name: "Staff member", role: denied || denyView ? "property_manager" : "administrator" } },
    organization: { organizationId: 7, organization: { timeZone: "UTC" } },
  } as unknown as Context);
  return { caller, stored, writes: () => writes, lookupWhere: () => lookupWhere };
}

for (const rentAgain of rentAgainValues) {
  test(`staff can save and read ${rentAgain} with server-authored metadata`, async () => {
    const { caller } = harness();
    const before = Date.now();
    const result = await caller.tenants.update({
      id: 42,
      ...details,
      rentAgain,
      rentAgainReason: rentAgain === "REVIEW" ? "  Check prior references  " : undefined,
      // Unknown client-supplied metadata must not influence the stored audit fields.
      ...{ rentAgainChangedById: 99, rentAgainChangedByName: "Forged", rentAgainChangedAt: new Date(0) },
    });
    assert.equal(result.rentAgain, rentAgain);
    assert.equal(result.rentAgainReason, rentAgain === "REVIEW" ? "Check prior references" : null);
    assert.equal(result.rentAgainChangedById, 3);
    assert.equal(result.rentAgainChangedByName, "Staff member");
    assert.ok(result.rentAgainChangedAt! >= new Date(before));
    assert.ok(result.rentAgainChangedAt! <= new Date());
    assert.equal((await caller.tenants.byId({ id: 42 }))?.rentAgain, rentAgain);
    assert.equal((await caller.tenants.list())[0]?.rentAgain, rentAgain);
  });
}
for (const rentAgainReason of [undefined, null, "", "  \t\n"]) {
  test(`REVIEW rejects missing or blank reason ${JSON.stringify(rentAgainReason)}`, async () => {
    const { caller, writes } = harness();
    await assert.rejects(caller.tenants.update({ id: 42, ...details, rentAgain: "REVIEW", rentAgainReason }), {
      code: "BAD_REQUEST",
    });
    assert.equal(writes(), 0);
  });
}

test("unrelated edits and identical assessments preserve last-change metadata", async () => {
  const { caller, stored } = harness();
  await caller.tenants.update({ id: 42, ...details, rentAgain: "REVIEW", rentAgainReason: "References" });
  const original = { ...stored };
  await caller.tenants.update({ id: 42, ...details, phone: "555-0100" });
  assert.equal(stored.rentAgain, original.rentAgain);
  assert.equal(stored.rentAgainReason, original.rentAgainReason);
  assert.equal(stored.rentAgainChangedAt, original.rentAgainChangedAt);
  assert.equal(stored.rentAgainChangedById, original.rentAgainChangedById);
  await caller.tenants.update({ id: 42, ...details, rentAgain: "REVIEW", rentAgainReason: " References " });
  assert.equal(stored.rentAgainChangedAt, original.rentAgainChangedAt);
});

test("reason changes are audited and an explicit null clears the assessment", async () => {
  const { caller, stored } = harness();
  await caller.tenants.update({ id: 42, ...details, rentAgain: "REVIEW", rentAgainReason: "References" });
  stored.rentAgainChangedAt = new Date(0);
  await caller.tenants.update({ id: 42, ...details, rentAgain: "REVIEW", rentAgainReason: "Updated references" });
  assert.equal(stored.rentAgainReason, "Updated references");
  assert.ok(stored.rentAgainChangedAt! > new Date(0));
  await caller.tenants.update({ id: 42, ...details, rentAgain: null });
  assert.equal(stored.rentAgain, null);
  assert.equal(stored.rentAgainReason, null);
  assert.equal(stored.rentAgainChangedById, 3);
});

test("assessment validation rejects invalid decisions, orphaned reasons, and reasons for unset decisions", () => {
  for (const assessment of [
    { rentAgain: "MAYBE" },
    { rentAgainReason: "Orphan" },
    { rentAgain: null, rentAgainReason: "Orphan" },
  ]) {
    assert.equal(updateTenantInputSchema.safeParse({ id: 42, ...details, ...assessment }).success, false);
  }
});

test("view permission does not grant permission to change an assessment", async () => {
  const { caller, writes } = harness({ denied: true });
  await assert.rejects(caller.tenants.update({ id: 42, ...details, rentAgain: "NO" }), { code: "FORBIDDEN" });
  assert.equal((await caller.tenants.byId({ id: 42 }))?.id, 42);
  assert.equal((await caller.tenants.list()).length, 1);
  assert.equal(writes(), 0);
});

test("tenant view permission gates assessment reads", async () => {
  const { caller } = harness({ denyView: true });
  await assert.rejects(caller.tenants.byId({ id: 42 }), { code: "FORBIDDEN" });
  await assert.rejects(caller.tenants.list(), { code: "FORBIDDEN" });
});

test("a tenant outside the organization cannot be changed", async () => {
  const { caller, writes, lookupWhere } = harness({ foreign: true });
  await assert.rejects(caller.tenants.update({ id: 42, ...details, rentAgain: "NO" }), (error: unknown) => {
    assert.ok(error instanceof TRPCError);
    assert.ok(error.cause instanceof Prisma.PrismaClientKnownRequestError);
    assert.equal(error.cause.code, "P2025");
    return true;
  });
  assert.deepEqual(lookupWhere(), { id: 42, organizationId: 7 });
  assert.equal(writes(), 0);
});

test("serialization conflicts return a retryable conflict", async () => {
  const { caller, writes } = harness({ conflict: true });
  await assert.rejects(caller.tenants.update({ id: 42, ...details, rentAgain: "YES" }), {
    code: "CONFLICT",
    message: /refresh and try again/,
  });
  assert.equal(writes(), 0);
});

test("edit-only staff updates preserve assessment storage but redact response fields", async () => {
  const { caller, stored } = harness({ denyView: true });
  stored.rentAgain = "REVIEW";
  stored.rentAgainReason = "Private reason";
  stored.rentAgainChangedById = 9;
  stored.rentAgainChangedByName = "Private author";
  stored.rentAgainChangedAt = new Date("2026-01-01");
  const result = await caller.tenants.update({ id: 42, ...details, phone: "555-0111" });
  for (const field of [
    "rentAgain",
    "rentAgainReason",
    "rentAgainChangedAt",
    "rentAgainChangedById",
    "rentAgainChangedByName",
  ] as const)
    assert.equal(result[field], null);
  assert.equal(stored.rentAgain, "REVIEW");
  assert.equal(stored.rentAgainReason, "Private reason");
  assert.equal(stored.rentAgainChangedByName, "Private author");
  const changed = await caller.tenants.update({
    id: 42,
    ...details,
    rentAgain: "NO",
    rentAgainReason: "New assessment",
  });
  assert.equal(changed.rentAgain, null);
  assert.equal(changed.rentAgainReason, null);
  assert.equal(changed.rentAgainChangedByName, null);
  assert.equal(stored.rentAgain, "NO");
  assert.equal(stored.rentAgainReason, "New assessment");
});
