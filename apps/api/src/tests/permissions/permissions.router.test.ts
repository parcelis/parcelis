import assert from "node:assert/strict";
import test from "node:test";
import { permissionResourceValues, supportsPermissionAction } from "@parcelis/schemas";
import { TRPCError } from "@trpc/server";
import type { PrismaClient } from "@parcelis/db";
import { appRouter } from "../../router/app.router";
import type { Context } from "../../router/context";

function createDeniedCaller(
  overrides: Partial<PrismaClient> = {},
  role: "property_manager" | "administrator" = "property_manager",
) {
  const user = {
    id: 1,
    name: "Restricted User",
    email: "restricted@example.com",
    phone: null,
    profileImageObjectKey: null,
    role,
    accountStatus: "active" as const,
    defaultOrganizationId: 1,
  };
  const prisma = {
    rolePermission: { findUnique: async () => null },
    note: {
      findFirstOrThrow: async () => ({
        propertyId: 1,
        unitId: null,
        tenantId: null,
        maintenanceTicketId: null,
        applicationId: null,
        invoiceId: null,
      }),
    },
    ...overrides,
  } as unknown as PrismaClient;
  const context = {
    prisma,
    req: {},
    res: {},
    session: { userId: user.id, user },
    organization: {
      id: 1,
      userId: user.id,
      organizationId: 1,
      role: "member" as const,
      createdAt: new Date(),
      updatedAt: new Date(),
      organization: {
        id: 1,
        name: "Test Organization",
        slug: "test-organization",
        currencyCode: "EUR",
        seedKey: null,
        avatarObjectKey: null,
        darkAvatarObjectKey: null,
        addressLine1: null,
        addressLine2: null,
        city: null,
        region: null,
        postalCode: null,
        phone: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    },
  } as unknown as Context;

  return appRouter.createCaller(context);
}

async function expectForbidden(operation: () => Promise<unknown>) {
  await assert.rejects(operation, (error: unknown) => error instanceof TRPCError && error.code === "FORBIDDEN");
}

test("API denies resource reads when view permission is missing", async () => {
  const caller = createDeniedCaller();
  await Promise.all([
    expectForbidden(() => caller.properties.list()),
    expectForbidden(() => caller.leases.byId({ id: 1 })),
    expectForbidden(() => caller.leases.lifecycleEvents({ id: 1 })),
    expectForbidden(() => caller.activityEvents.list({ subjectType: "lease", subjectId: 1 })),
    expectForbidden(() => caller.tenants.list()),
    expectForbidden(() => caller.applications.list()),
    expectForbidden(() => caller.maintenance.list()),
    expectForbidden(() => caller.units.list({})),
    expectForbidden(() => caller.users.list()),
  ]);
});

test("tenant listing hides leases when lease view permission is missing", async () => {
  const caller = createDeniedCaller({
    rolePermission: {
      findUnique: async ({ where }: { where: { role_resource: { resource: string } } }) => ({
        canView: where.role_resource.resource === "tenants",
      }),
      findMany: async () => [{ resource: "tenants", canView: true }],
    },
    tenant: {
      findMany: async () => [
        {
          id: 4,
          firstName: "Sam",
          lastName: "Tenant",
          archivedAt: null,
          imageObjectKey: null,
          emergencyContacts: [],
          leases: [
            {
              lease: {
                id: 7,
                startsOn: new Date("2026-01-01"),
                endsOn: null,
                status: "active",
                termType: "month_to_month",
                monthlyRentCents: 100_000,
                propertyId: 2,
                unitId: 3,
                property: { id: 2, name: "Example Property" },
                unit: { name: "1A" },
              },
            },
          ],
        },
      ],
    },
  } as unknown as Partial<PrismaClient>);

  const tenants = await caller.tenants.list();

  assert.equal(tenants.length, 1);
  assert.equal(tenants[0]?.firstName, "Sam");
  assert.deepEqual(tenants[0]?.leases, []);
  assert.equal(tenants[0]?.tenantStatus, null);
});

test("tenant listing includes leases when lease view permission is granted", async () => {
  const caller = createDeniedCaller({
    rolePermission: {
      findUnique: async ({ where }: { where: { role_resource: { resource: string } } }) => ({
        canView: ["tenants", "leases", "properties", "units"].includes(where.role_resource.resource),
      }),
      findMany: async () =>
        ["tenants", "leases", "properties", "units"].map((resource) => ({
          resource,
          canView: true,
        })),
    },
    tenant: {
      findMany: async () => [
        {
          id: 4,
          firstName: "Sam",
          lastName: "Tenant",
          archivedAt: null,
          imageObjectKey: null,
          emergencyContacts: [],
          leases: [
            {
              lease: {
                id: 7,
                startsOn: new Date("2026-01-01"),
                endsOn: null,
                status: "active",
                termType: "month_to_month",
                monthlyRentCents: 100_000,
                propertyId: 2,
                unitId: 3,
                property: { id: 2, name: "Example Property" },
                unit: { name: "1A" },
              },
            },
          ],
        },
      ],
    },
  } as unknown as Partial<PrismaClient>);

  const tenants = await caller.tenants.list();

  assert.equal(tenants.length, 1);
  assert.equal(tenants[0]?.firstName, "Sam");
  assert.equal(tenants[0]?.leases.length, 1);
  assert.equal(tenants[0]?.leases[0]?.id, 7);
  assert.equal(tenants[0]?.leases[0]?.monthlyRentCents, 100_000);
  assert.equal(tenants[0]?.leases[0]?.unitLabel, "1A");
  assert.equal(tenants[0]?.tenantStatus, "active");
});

test("tenant listing preserves archive status without lease view permission", async () => {
  const caller = createDeniedCaller({
    rolePermission: {
      findUnique: async () => ({ canView: true }),
      findMany: async () => [{ resource: "tenants", canView: true }],
    },
    tenant: {
      findMany: async () => [
        {
          id: 4,
          archivedAt: new Date("2026-01-01"),
          imageObjectKey: null,
          leases: [],
        },
      ],
    },
  } as unknown as Partial<PrismaClient>);

  const tenants = await caller.tenants.list();

  assert.equal(tenants[0]?.tenantStatus, "archived");
  assert.deepEqual(tenants[0]?.leases, []);
});

test("tenant details hide leases when lease view permission is missing", async () => {
  const caller = createDeniedCaller({
    rolePermission: {
      findUnique: async ({ where }: { where: { role_resource: { resource: string } } }) => ({
        canView: where.role_resource.resource === "tenants",
      }),
      findMany: async () => [{ resource: "tenants", canView: true }],
    },
    tenant: {
      findFirst: async () => ({
        id: 4,
        firstName: "Sam",
        lastName: "Tenant",
        archivedAt: null,
        imageObjectKey: null,
        emergencyContacts: [],
        leases: [
          {
            lease: {
              id: 7,
              status: "active",
              monthlyRentCents: 100_000,
              property: { id: 2, name: "Example Property" },
              unit: { name: "1A" },
              invoices: [{ id: 8, invoiceNumber: "INV-8", balanceCents: 100_000 }],
            },
          },
        ],
      }),
    },
  } as unknown as Partial<PrismaClient>);

  const tenant = await caller.tenants.byId({ id: 4 });

  assert.ok(tenant);
  assert.equal(tenant.firstName, "Sam");
  assert.deepEqual(tenant.leases, []);
  assert.equal(tenant.tenantStatus, null);
});

test("API denies archive operations when archive permission is missing", async () => {
  const caller = createDeniedCaller();
  await Promise.all([
    expectForbidden(() => caller.leases.archive({ id: 1 })),
    expectForbidden(() => caller.leases.reactivate({ id: 1 })),
    expectForbidden(() => caller.properties.archive({ id: 1 })),
    expectForbidden(() => caller.properties.inactivate({ id: 1 })),
    expectForbidden(() => caller.properties.reactivate({ id: 1 })),
    expectForbidden(() => caller.tenants.archive({ id: 1 })),
    expectForbidden(() => caller.tenants.reactivate({ id: 1 })),
    expectForbidden(() => caller.applications.archive({ id: 1 })),
    expectForbidden(() => caller.applications.reactivate({ id: 1 })),
    expectForbidden(() => caller.maintenance.archive({ id: 1 })),
  ]);
});

test("API denies lease activation retry when edit permission is missing", async () => {
  const caller = createDeniedCaller();
  await expectForbidden(() => caller.leases.retryActivation({ id: 1 }));
  await expectForbidden(() => caller.leases.retryExpiration({ id: 1 }));
  await expectForbidden(() => caller.leases.retryRentGeneration({ id: 1 }));
});

test("rent generation retry requires invoice creation permission", async () => {
  const caller = createDeniedCaller({
    rolePermission: {
      findUnique: async ({ where }: { where: { role_resource: { resource: string } } }) =>
        where.role_resource.resource === "leases" ? { canEdit: true } : null,
    },
  } as unknown as Partial<PrismaClient>);
  await expectForbidden(() => caller.leases.retryRentGeneration({ id: 1 }));
});

test("API denies lease creation when create permission is missing", async () => {
  const caller = createDeniedCaller();
  await expectForbidden(() => caller.leases.finalizeDraft({ leaseId: 1, expectedRevision: 0 }));
  await expectForbidden(() =>
    caller.leases.create({
      propertyId: 1,
      unitId: 1,
      tenantIds: [1],
      monthlyRentCents: 100_000,
      termType: "fixed",
      startsOn: new Date("2026-01-01"),
      endsOn: null,
      status: "draft",
    }),
  );
});

test("API denies user creation when create permission is missing", async () => {
  const caller = createDeniedCaller();
  const userCreateInput = {
    name: "New User",
    email: "new-user@example.com",
    phone: null,
    role: "property_manager" as const,
  };
  await expectForbidden(() =>
    caller.users.create({
      ...userCreateInput,
      password: process.env.TEST_USER_PASSWORD ?? "",
    }),
  );
});

test("API denies user changes when the matching permission is missing", async () => {
  const caller = createDeniedCaller();
  await Promise.all([
    expectForbidden(() =>
      caller.users.update({
        id: 1,
        name: process.env.TEST_USER_NAME ?? "",
        email: process.env.TEST_USER_EMAIL ?? "",
        phone: null,
        role: "property_manager",
      }),
    ),
    expectForbidden(() => caller.users.updateAccountStatus({ id: 1, accountStatus: "disabled" })),
    expectForbidden(() => caller.users.delete({ id: 1 })),
  ]);
});

test("API denies every supported note subject when note view permission is missing", async () => {
  const caller = createDeniedCaller();
  await Promise.all([
    expectForbidden(() => caller.notes.list({ propertyId: 1, limit: 10 })),
    expectForbidden(() => caller.notes.list({ unitId: 1, limit: 10 })),
    expectForbidden(() => caller.notes.list({ tenantId: 1, limit: 10 })),
    expectForbidden(() => caller.notes.list({ applicationId: 1, limit: 10 })),
    expectForbidden(() => caller.notes.list({ maintenanceTicketId: 1, limit: 10 })),
    expectForbidden(() => caller.notes.list({ invoiceId: 1, limit: 10 })),
  ]);
});

test("API denies note create, edit, and delete when the matching permission is missing", async () => {
  const caller = createDeniedCaller();
  await Promise.all([
    expectForbidden(() => caller.notes.create({ propertyId: 1, body: "Restricted" })),
    expectForbidden(() => caller.notes.update({ id: 1, body: "Restricted" })),
    expectForbidden(() => caller.notes.delete({ id: 1 })),
  ]);
});

test("API denies lease deletion when delete permission is missing", async () => {
  await expectForbidden(() => createDeniedCaller().leases.delete({ id: 1 }));
});

test("lease details allow lease-only viewing and scope reads to the active organization", async () => {
  const lease = {
    id: 7,
    currencyCode: null,
    archivedAt: new Date(),
    rentDueDay: 1,
    property: { id: 2, name: "Example" },
    unit: { id: 3, name: "1A" },
    tenants: [
      { rentShareCents: null, depositShareCents: null, tenant: { id: 4, firstName: "Sam", lastName: "Tenant" } },
    ],
    invoices: [],
  };
  const caller = createDeniedCaller({
    rolePermission: {
      findUnique: async ({ where }: { where: { role_resource: { resource: string } } }) => ({
        canView: where.role_resource.resource === "leases",
      }),
    },
    lease: {
      findFirst: async ({
        where,
        select,
      }: {
        where: { id: number; organizationId: number };
        select: { rentDueDay: boolean };
      }) => {
        assert.equal(where.organizationId, 1);
        assert.equal(select.rentDueDay, true);
        return where.id === lease.id ? lease : null;
      },
    },
  } as unknown as Partial<PrismaClient>);

  await expectForbidden(() => caller.properties.list());
  assert.deepEqual(await caller.leases.byId({ id: lease.id }), {
    ...lease,
    currencyCode: "EUR",
    hasPendingAmendment: false,
    renewalEligibility: {
      allowed: false,
      reasonCode: "archived",
      reason: "Unarchive this lease before renewing.",
    },
    tenantAllocations: [],
    tenants: lease.tenants.map(({ tenant }) => tenant),
  });
  assert.equal(await caller.leases.byId({ id: 99 }), null);
});

test("role updates preserve disabled application permissions and update them only when enabled", async () => {
  const previous = process.env.FEATURE_FLAG_APPLICATIONS_ENABLED;
  const writes: string[] = [];
  const caller = createDeniedCaller(
    {
      rolePermission: {
        upsert: (input: { create: { resource: string } }) => {
          writes.push(input.create.resource);
          return Promise.resolve(input.create);
        },
      },
      $transaction: (operations: Promise<unknown>[]) => Promise.all(operations),
    } as unknown as Partial<PrismaClient>,
    "administrator",
  );
  try {
    for (const value of ["false", "true"]) {
      process.env.FEATURE_FLAG_APPLICATIONS_ENABLED = value;
      writes.length = 0;
      await caller.roles.updatePermissions({
        role: "property_manager",
        permissions: permissionResourceValues.map((resource) => ({
          resource,
          view: true,
          create: true,
          edit: true,
          delete: true,
          archive: supportsPermissionAction(resource, "archive") ? true : undefined,
        })),
      });
      assert.deepEqual(
        writes,
        permissionResourceValues.filter(
          (resource) => value === "true" || !["applications", "application_notes"].includes(resource),
        ),
      );
    }
  } finally {
    if (previous === undefined) delete process.env.FEATURE_FLAG_APPLICATIONS_ENABLED;
    else process.env.FEATURE_FLAG_APPLICATIONS_ENABLED = previous;
  }
});
