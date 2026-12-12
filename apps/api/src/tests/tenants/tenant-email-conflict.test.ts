import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "@parcelis/db";
import { TRPCError } from "@trpc/server";
import { appRouter } from "../../router/app.router";
import type { Context } from "../../router/context";

function createCaller(prisma: unknown) {
  return appRouter.createCaller({
    prisma: {
      ...(prisma as object),
      $transaction: async (callback: (tx: unknown) => Promise<unknown>) => callback(prisma),
    },
    req: { headers: {} },
    transport: "trpc",
    principal: { kind: "user", userId: 1 },
    session: {
      userId: 1,
      user: {
        id: 1,
        name: "Test Admin",
        email: "admin@example.test",
        phone: null,
        profileImageObjectKey: null,
        role: "administrator",
        accountStatus: "active",
        defaultOrganizationId: 1,
      },
    },
    organization: {
      organizationId: 1,
      role: "administrator",
      organization: { id: 1, name: "Test Org", slug: "test-org" },
    },
  } as unknown as Context);
}

function createUniqueConstraintError() {
  return new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
    code: "P2002",
    clientVersion: "7.10.1",
    meta: { target: ["organizationId", "email"] },
  });
}

const baseTenantInput = {
  firstName: "Jane",
  lastName: "Doe",
  email: "jane@example.test",
  phone: "",
  emergencyContactFirstName: "",
  emergencyContactLastName: "",
  emergencyContactPhone: "",
  accountStatus: "invitation_pending" as const,
  insuranceStatus: "not_on_file" as const,
};

test("tenants.create translates P2002 into a duplicate-email CONFLICT error", async () => {
  const caller = createCaller({
    tenant: {
      create: async () => {
        throw createUniqueConstraintError();
      },
    },
  });

  await assert.rejects(
    () => caller.tenants.create(baseTenantInput),
    (error: unknown) => {
      assert.ok(error instanceof TRPCError);
      assert.equal(error.code, "CONFLICT");
      assert.equal(error.message, "A tenant with this email address already exists in this organization.");
      assert.equal((error.cause as { reason?: string } | undefined)?.reason, "duplicate_tenant_email");
      return true;
    },
  );
});

test("tenants.update translates P2002 into a duplicate-email CONFLICT error", async () => {
  const caller = createCaller({
    tenant: {
      findFirstOrThrow: async () => ({ id: 42 }),
      update: async () => {
        throw createUniqueConstraintError();
      },
    },
  });

  await assert.rejects(
    () => caller.tenants.update({ id: 42, ...baseTenantInput }),
    (error: unknown) => {
      assert.ok(error instanceof TRPCError);
      assert.equal(error.code, "CONFLICT");
      assert.equal(error.message, "A tenant with this email address already exists in this organization.");
      assert.equal((error.cause as { reason?: string } | undefined)?.reason, "duplicate_tenant_email");
      return true;
    },
  );
});

test("tenants.create does not map non-P2002 errors to CONFLICT", async () => {
  const unexpected = new Error("Database connection lost");
  const caller = createCaller({
    tenant: {
      create: async () => {
        throw unexpected;
      },
    },
  });

  await assert.rejects(
    () => caller.tenants.create(baseTenantInput),
    (error: unknown) => {
      assert.ok(error instanceof TRPCError);
      assert.equal(error.code, "INTERNAL_SERVER_ERROR");
      assert.equal(error.cause, unexpected);
      return true;
    },
  );
});
