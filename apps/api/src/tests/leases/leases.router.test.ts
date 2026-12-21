import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "@parcelis/db";
import { createLeaseInputSchema } from "@parcelis/schemas";
import { TRPCError } from "@trpc/server";
import { appRouter } from "../../router/app.router";
import type { Context } from "../../router/context";
import { withLeaseSelectionQueries } from "./lease-selection-fixture";

function createCaller(prisma: unknown, role = "administrator") {
  return appRouter.createCaller({
    prisma,
    session: { user: { id: 1, role } },
    organization: { organizationId: 7, organization: { timeZone: "UTC", allowPartialPayments: true } },
  } as unknown as Context);
}

const individualLeaseInput = {
  propertyId: 2,
  unitId: 3,
  tenantIds: [11, 12],
  billingResponsibility: "individual" as const,
  allowPartialPayments: true,
  securityDepositCents: 3_000,
  monthlyRentCents: 10_000,
  termType: "fixed" as const,
  startsOn: new Date("2026-01-01"),
  endsOn: new Date("2026-02-28"),
  status: "active" as const,
  tenantAllocations: [
    { tenantId: 11, rentShareCents: 4_000, depositShareCents: 1_000 },
    { tenantId: 12, rentShareCents: 6_000, depositShareCents: 2_000 },
  ],
};

for (const route of ["tenants", "leases"] as const) {
  test(`${route} lease creation rejects a future active start`, async () => {
    const startsOn = new Date();
    startsOn.setUTCFullYear(startsOn.getUTCFullYear() + 1);
    const caller = createCaller({});
    const input = { ...individualLeaseInput, startsOn, endsOn: startsOn };
    await assert.rejects(route === "tenants" ? caller.tenants.createLease(input) : caller.leases.create(input), {
      code: "BAD_REQUEST",
      message: /Future leases must be completed/,
    });
  });

  test(`${route} lease creation rejects overlap with a scheduled lease`, async () => {
    const tx = {
      property: { findFirstOrThrow: async () => ({ id: 2, occupiedUnits: 0 }) },
      unit: { findFirstOrThrow: async () => ({ id: 3 }) },
      tenant: {
        findFirstOrThrow: async () => ({ id: 11 }),
        findMany: async () => [{ id: 11 }, { id: 12 }],
      },
      lease: {
        findFirst: async ({
          where,
        }: {
          where: { organizationId: number; status: { in: string[] }; OR: unknown[] };
        }) => {
          assert.equal(where.organizationId, 7);
          assert.deepEqual(where.status.in, ["active", "notice", "scheduled"]);
          assert.deepEqual(where.OR, [
            { endsOn: null },
            { continueMonthToMonthAfterEnd: true },
            { endsOn: { gte: individualLeaseInput.startsOn } },
          ]);
          return { id: 30 };
        },
      },
    };
    const caller = createCaller({
      $transaction: async (callback: (client: typeof tx) => Promise<unknown>) =>
        callback(withLeaseSelectionQueries(tx)),
    });
    await assert.rejects(
      route === "tenants"
        ? caller.tenants.createLease(individualLeaseInput)
        : caller.leases.create(individualLeaseInput),
      { code: "CONFLICT", message: /overlapping dates/ },
    );
  });
}

for (const route of ["tenants", "leases"] as const) {
  test(`${route} draft creation does not write invoices`, async () => {
    let invoiceWrites = 0;
    const tx = {
      property: { findFirstOrThrow: async () => ({ id: 2, occupiedUnits: 0 }) },
      unit: { findFirstOrThrow: async () => ({ id: 3 }) },
      tenant: { findFirstOrThrow: async () => ({ id: 11 }), findMany: async () => [{ id: 11 }, { id: 12 }] },
      lease: { create: async () => ({ id: 4, startsOn: individualLeaseInput.startsOn, monthlyRentCents: 10_000 }) },
      invoice: {
        create: async () => {
          invoiceWrites += 1;
        },
      },
    };
    const caller = createCaller({
      $transaction: async (callback: (client: typeof tx) => Promise<unknown>) =>
        callback(withLeaseSelectionQueries(tx)),
    });
    const input = { ...individualLeaseInput, status: "draft" as const };

    const created = route === "tenants" ? await caller.tenants.createLease(input) : await caller.leases.create(input);

    assert.equal(created.invoiceSummary, null);
    assert.equal(invoiceWrites, 0);
  });

  test(`${route} completed creation requires invoice permission`, async () => {
    const caller = createCaller(
      {
        rolePermission: {
          findUnique: async ({ where }: { where: { role_resource: { resource: string } } }) => ({
            canCreate: where.role_resource.resource !== "invoices",
            canView: true,
          }),
        },
      },
      "lease_manager",
    );

    await assert.rejects(
      route === "tenants"
        ? caller.tenants.createLease(individualLeaseInput)
        : caller.leases.create(individualLeaseInput),
      { code: "FORBIDDEN", message: /create invoices/ },
    );
  });

  test(`${route} fails creation when a rent invoice cannot be written`, async () => {
    const tx = {
      property: { findFirstOrThrow: async () => ({ id: 2, occupiedUnits: 0 }), update: async () => ({ id: 2 }) },
      unit: { findFirstOrThrow: async () => ({ id: 3 }) },
      tenant: { findFirstOrThrow: async () => ({ id: 11 }), findMany: async () => [{ id: 11 }, { id: 12 }] },
      lease: {
        findFirst: async () => null,
        create: async () => ({ id: 4, startsOn: individualLeaseInput.startsOn, monthlyRentCents: 10_000 }),
      },
      invoiceCharge: {
        findFirst: async ({ where }: { where: { organizationId: number } }) => {
          assert.equal(where.organizationId, 7);
          return { id: 5, name: "Rent", description: "Monthly rent" };
        },
        findFirstOrThrow: async ({ where }: { where: { organizationId: number } }) => {
          assert.equal(where.organizationId, 7);
          return { id: 5, name: "Rent", description: "Monthly rent" };
        },
      },
      invoice: {
        create: async () => {
          throw new Error("Invoice write failed");
        },
      },
    };
    const caller = createCaller({
      $transaction: async (callback: (client: typeof tx) => Promise<unknown>) =>
        callback(withLeaseSelectionQueries(tx)),
    });

    await assert.rejects(
      route === "tenants"
        ? caller.tenants.createLease(individualLeaseInput)
        : caller.leases.create(individualLeaseInput),
      /Invoice write failed/,
    );
  });
}

for (const [name, input, message] of [
  [
    "zero rent allocations",
    {
      ...individualLeaseInput,
      tenantAllocations: [
        { tenantId: 11, rentShareCents: 0, depositShareCents: 1_000 },
        { tenantId: 12, rentShareCents: 10_000, depositShareCents: 2_000 },
      ],
    },
    "Too small: expected number to be >0",
  ],
  [
    "duplicate allocation tenants",
    {
      ...individualLeaseInput,
      tenantAllocations: [
        { tenantId: 11, rentShareCents: 4_000, depositShareCents: 1_000 },
        { tenantId: 11, rentShareCents: 6_000, depositShareCents: 2_000 },
      ],
    },
    "Provide one allocation for each selected tenant.",
  ],
  [
    "missing tenant allocations",
    { ...individualLeaseInput, tenantAllocations: [individualLeaseInput.tenantAllocations[0]!] },
    "Provide one allocation for each selected tenant.",
  ],
  [
    "rent allocation mismatches",
    {
      ...individualLeaseInput,
      tenantAllocations: [
        { tenantId: 11, rentShareCents: 4_000, depositShareCents: 1_000 },
        { tenantId: 12, rentShareCents: 5_000, depositShareCents: 2_000 },
      ],
    },
    "Tenant rent allocations must equal the monthly rent.",
  ],
  [
    "deposit allocation mismatches",
    {
      ...individualLeaseInput,
      tenantAllocations: [
        { tenantId: 11, rentShareCents: 4_000, depositShareCents: 1_000 },
        { tenantId: 12, rentShareCents: 6_000, depositShareCents: 1_000 },
      ],
    },
    "Tenant deposit allocations must equal the security deposit.",
  ],
] as const) {
  test(`individual lease validation rejects ${name}`, () => {
    const result = createLeaseInputSchema.safeParse(input);
    assert.equal(result.success, false);
    if (!result.success) assert.ok(result.error.issues.some((issue) => issue.message === message));
  });
}

for (const route of ["tenants", "leases"] as const) {
  for (const [billingResponsibility, expectedAmounts, expectedRecipients, expectedSourceKeys] of [
    [
      "joint",
      [10_000, 10_000],
      [
        [11, 12],
        [11, 12],
      ],
      ["rent:2026-01:joint", "rent:2026-02:joint"],
    ],
    [
      "individual",
      [4_000, 6_000, 4_000, 6_000],
      [[11], [12], [11], [12]],
      ["rent:2026-01:tenant:11", "rent:2026-01:tenant:12", "rent:2026-02:tenant:11", "rent:2026-02:tenant:12"],
    ],
  ] as const) {
    test(`${route} ${billingResponsibility} lease generation creates invoices with the correct amounts and recipients`, async () => {
      const invoiceData: Array<{ amountCents: number; sourceKey: string }> = [];
      const recipientData: Array<{ invoiceId: number; tenantId: number }> = [];
      const activityData: Array<{ action: string; metadata: unknown }> = [];
      let leaseData: unknown;
      const input = {
        ...individualLeaseInput,
        billingResponsibility,
        tenantAllocations: billingResponsibility === "joint" ? [] : individualLeaseInput.tenantAllocations,
      };
      const tx = {
        property: {
          findFirstOrThrow: async () => ({ id: 2, occupiedUnits: 0 }),
          update: async () => ({ id: 2, occupiedUnits: 1 }),
        },
        unit: { findFirstOrThrow: async () => ({ id: 3 }) },
        tenant: { findFirstOrThrow: async () => ({ id: 11 }), findMany: async () => [{ id: 11 }, { id: 12 }] },
        lease: {
          findFirst: async () => null,
          create: async ({ data }: { data: unknown }) => {
            leaseData = data;
            return {
              id: 4,
              startsOn: input.startsOn,
              endsOn: input.endsOn,
              billingResponsibility,
              monthlyRentCents: input.monthlyRentCents,
              securityDepositCents: input.securityDepositCents,
              tenants: [],
            };
          },
        },
        invoiceCharge: {
          findFirst: async ({ where }: { where: { organizationId: number } }) => {
            assert.equal(where.organizationId, 7);
            return { id: 5, name: "Rent", description: "Monthly rent" };
          },
          findFirstOrThrow: async ({ where }: { where: { organizationId: number } }) => {
            assert.equal(where.organizationId, 7);
            return { id: 5, name: "Rent", description: "Monthly rent" };
          },
        },
        invoice: {
          create: async ({ data }: { data: { amountCents: number; sourceKey: string } }) => {
            invoiceData.push(data);
            return { id: invoiceData.length, invoiceNumber: invoiceData.length, organizationId: 7, propertyId: 2 };
          },
          aggregate: async () => ({
            _count: { _all: invoiceData.length },
            _sum: { amountCents: invoiceData.reduce((sum, invoice) => sum + invoice.amountCents, 0) },
          }),
        },
        invoiceRecipient: {
          createMany: async ({ data }: { data: Array<{ invoiceId: number; tenantId: number }> }) => {
            recipientData.push(...data.map(({ invoiceId, tenantId }) => ({ invoiceId, tenantId })));
          },
        },
        invoiceItem: { createMany: async () => ({ count: expectedAmounts.length }) },
        activityEvent: {
          create: async ({ data }: { data: { action: string; metadata: unknown } }) => {
            activityData.push(data);
            return { id: activityData.length };
          },
        },
      };
      const caller = createCaller({
        ...tx,
        $transaction: async (callback: (client: typeof tx) => Promise<unknown>) =>
          callback(withLeaseSelectionQueries(tx)),
      });

      const created = route === "tenants" ? await caller.tenants.createLease(input) : await caller.leases.create(input);

      assert.deepEqual(
        activityData.filter(({ action }) => action === "lease.activated").map(({ metadata }) => metadata),
        [{ nextStatus: "active", startsOn: "2026-01-01" }],
      );
      assert.deepEqual(
        invoiceData.map(({ amountCents }) => amountCents),
        expectedAmounts,
      );
      assert.deepEqual(
        recipientData,
        expectedRecipients.flatMap((tenantIds, index) =>
          tenantIds.map((tenantId) => ({ invoiceId: index + 1, tenantId })),
        ),
      );
      assert.deepEqual(
        invoiceData.map(({ sourceKey }) => sourceKey),
        expectedSourceKeys,
      );
      assert.deepEqual(created.invoiceSummary, {
        invoiceCount: expectedAmounts.length,
        rentTotalCents: expectedAmounts.reduce((sum, amount) => sum + amount, 0),
      });

      const { tenants, rentGeneratedThrough } = leaseData as {
        tenants: { create: unknown[] };
        rentGeneratedThrough: Date;
      };
      assert.deepEqual(rentGeneratedThrough, input.endsOn);
      assert.deepEqual(
        tenants.create,
        input.tenantIds.map((tenantId, index) => ({
          tenantId,
          rentShareCents: input.tenantAllocations[index]?.rentShareCents,
          depositShareCents: input.tenantAllocations[index]?.depositShareCents,
        })),
      );
    });
  }
}

for (const action of ["archive", "reactivate"] as const) {
  test(`lease ${action} scopes writes to the organization and preserves lease status`, async () => {
    let update: unknown;
    const caller = createCaller({
      lease: {
        update: async (input: unknown) => {
          update = input;
          return { id: 2 };
        },
      },
    });
    await caller.leases[action]({ id: 2 });
    const input = update as { where: unknown; data: { archivedAt: Date | null } };
    assert.deepEqual(input.where, { id: 2, organizationId: 7 });
    assert.deepEqual(Object.keys(input.data), ["archivedAt"]);
    if (action === "archive") assert.ok(input.data.archivedAt instanceof Date);
    else assert.equal(input.data.archivedAt, null);
  });
}

for (const [status, invoiceCount, allowed] of [
  ["draft", 0, true],
  ["draft", 1, false],
  ["active", 0, false],
  ["notice", 0, false],
  ["ended", 0, false],
] as const) {
  test(`lease deletion: ${status}, ${invoiceCount} invoices`, async () => {
    let deleted = false;
    let transactionOptions: unknown;
    const tx = {
      lease: {
        findFirstOrThrow: async ({ where }: { where: unknown }) => {
          assert.deepEqual(where, { id: 2, organizationId: 7 });
          return { id: 2, status, _count: { invoices: invoiceCount } };
        },
        delete: async ({ where }: { where: unknown }) => {
          assert.deepEqual(where, { id: 2, organizationId: 7 });
          deleted = true;
          return { id: 2 };
        },
      },
    };
    const caller = createCaller({
      $transaction: async (callback: (client: typeof tx) => Promise<unknown>, options: unknown) => {
        transactionOptions = options;
        return callback(withLeaseSelectionQueries(tx));
      },
    });
    if (allowed) {
      await caller.leases.delete({ id: 2 });
      assert.deepEqual(transactionOptions, { isolationLevel: "Serializable" });
    } else {
      await assert.rejects(
        () => caller.leases.delete({ id: 2 }),
        (error: unknown) => error instanceof TRPCError && error.code === "CONFLICT",
      );
    }
    assert.equal(deleted, allowed);
  });
}

test("property view/edit permission does not expose lease records or permit lease mutations", async () => {
  const property = {
    id: 1,
    legacyNotes: null,
    imageObjectKey: null,
    units: [
      {
        id: 1,
        name: "1A",
        bathrooms: null,
        amenities: [],
        utilities: [],
        _count: { leases: 1 },
      },
    ],
    maintenanceTickets: [],
  };
  const permission = { resource: "properties", canView: true, canEdit: true };
  const caller = createCaller(
    {
      rolePermission: {
        findMany: async () => [permission],
        findUnique: async ({ where }: { where: { role_resource: { resource: string } } }) =>
          where.role_resource.resource === "properties" ? permission : null,
      },
      property: {
        findMany: async ({ include }: { include: { leases: unknown } }) => {
          assert.equal(include.leases, false);
          return [property];
        },
        findFirst: async ({ include }: { include: { leases: unknown } }) => {
          assert.equal(include.leases, false);
          return property;
        },
      },
      invoice: { updateMany: async () => ({ count: 0 }) },
    },
    "property_manager",
  );
  assert.deepEqual((await caller.properties.list())[0]?.leases, []);
  assert.deepEqual((await caller.properties.list())[0]?.leaseHistory, []);
  assert.deepEqual((await caller.properties.list())[0]?.units, []);
  assert.equal((await caller.properties.list())[0]?.occupiedUnits, null);
  assert.deepEqual((await caller.properties.byId({ id: 1 }))?.leases, []);
  assert.deepEqual((await caller.properties.byId({ id: 1 }))?.leaseHistory, []);
  for (const action of ["archive", "reactivate", "delete"] as const) {
    await assert.rejects(
      () => caller.leases[action]({ id: 2 }),
      (error: unknown) => error instanceof TRPCError && error.code === "FORBIDDEN",
    );
  }
});

for (const action of ["archive", "reactivate", "delete"] as const) {
  test(`lease ${action} returns only confirmation fields without view permission`, async () => {
    const lease = {
      id: 2,
      archivedAt: null as Date | null,
      status: "draft",
      monthlyRentCents: 100_000,
      _count: { invoices: 0 },
    };
    const selectResult = (select: Record<string, boolean>) =>
      Object.fromEntries(Object.entries(lease).filter(([key]) => select[key]));
    const tx = {
      lease: {
        findFirstOrThrow: async () => lease,
        delete: async ({ select }: { select: Record<string, boolean> }) => {
          assert.deepEqual(select, { id: true });
          return selectResult(select);
        },
        update: async ({ data, select }: { data: { archivedAt: Date | null }; select: Record<string, boolean> }) => {
          assert.deepEqual(select, { id: true, archivedAt: true });
          lease.archivedAt = data.archivedAt;
          return selectResult(select);
        },
      },
    };
    const caller = createCaller(
      {
        ...tx,
        rolePermission: {
          findUnique: async () => ({
            canView: false,
            canArchive: action !== "delete",
            canDelete: action === "delete",
          }),
        },
        $transaction: async (callback: (client: typeof tx) => Promise<unknown>) =>
          callback(withLeaseSelectionQueries(tx)),
      },
      "property_manager",
    );
    const result = await caller.leases[action]({ id: 2 });
    assert.deepEqual(
      result,
      action === "delete"
        ? { id: 2 }
        : {
            id: 2,
            archivedAt: lease.archivedAt,
          },
    );
  });
}

for (const code of ["P2034", "P2025"] as const) {
  test(`lease deletion handles transaction error ${code}`, async () => {
    const cause = new Prisma.PrismaClientKnownRequestError("Transaction failed", {
      code,
      clientVersion: "7.10.0",
    });
    const caller = createCaller({
      $transaction: async (_callback: unknown, options: unknown) => {
        assert.deepEqual(options, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
        throw cause;
      },
    });
    await assert.rejects(
      () => caller.leases.delete({ id: 2 }),
      (error: unknown) => {
        assert.ok(error instanceof TRPCError);
        if (code === "P2034") {
          assert.equal(error.code, "CONFLICT");
          assert.equal(error.message, "The lease changed. Please try again.");
        } else {
          assert.equal(error.cause, cause);
        }
        return true;
      },
    );
  });
}

test("property rows return shared renewal eligibility for notice and ended leases", async () => {
  const makeLease = (id: number, status: "notice" | "ended") => ({
    id,
    propertyId: 1,
    unitId: id,
    archivedAt: null,
    status,
    termType: "fixed",
    startsOn: new Date("2025-01-01"),
    endsOn: new Date("2025-12-31"),
    continueMonthToMonthAfterEnd: false,
    renewal: null,
    monthlyRentCents: 100_000,
    amendmentEffectiveOn: null,
    unit: { name: String(id) },
    tenants: [],
    invoices: [],
  });
  const leases = [makeLease(1, "notice"), makeLease(2, "ended")];
  const property = {
    id: 1,
    legacyNotes: null,
    imageObjectKey: null,
    units: leases.map(({ unitId, unit }) => ({
      id: unitId,
      name: unit.name,
      archivedAt: null,
      bathrooms: null,
      amenities: [],
      utilities: [],
    })),
    maintenanceTickets: [],
    leases,
  };
  const caller = createCaller({
    property: {
      findMany: async () => [property],
      findFirst: async () => property,
    },
    invoice: { updateMany: async () => ({ count: 0 }) },
  });
  for (const result of [(await caller.properties.list())[0]!, (await caller.properties.byId({ id: 1 }))!]) {
    assert.deepEqual(
      result.leases.map((lease) => lease.renewalEligibility),
      [{ allowed: true }, { allowed: true }],
    );
  }
});

test("lease details return shared renewal eligibility for notice and ended leases", async () => {
  for (const status of ["notice", "ended"] as const) {
    const id = status === "notice" ? 9 : 10;
    const lease = {
      id,
      status,
      archivedAt: null,
      termType: "fixed",
      startsOn: new Date("2025-01-01"),
      endsOn: new Date("2025-12-31"),
      continueMonthToMonthAfterEnd: false,
      propertyId: 2,
      unitId: 3,
      currencyCode: null,
      amendmentEffectiveOn: null,
      renewedFromId: null,
      renewal: null,
      draftStep: null,
      revision: 1,
      monthlyRentCents: 100_000,
      rentChargeId: null,
      rentDueDay: 1,
      billingResponsibility: null,
      securityDepositCents: 0,
      property: { id: 2, name: "Example" },
      unit: { id: 3, name: "1A" },
      tenants: [],
    };
    const caller = createCaller({
      lease: {
        findFirst: async ({ where }: { where: { id?: number; organizationId?: number; status?: string } }) =>
          where.id === id && where.status === undefined ? lease : null,
      },
    });
    assert.deepEqual((await caller.leases.byId({ id }))?.renewalEligibility, { allowed: true });
  }
});

test("archiving hides leases from property collections while preserving history and metrics", async () => {
  const leases = ["active", "notice", "ended"].map((status, index) => ({
    id: index + 1,
    unitId: index + 1,
    archivedAt: null as Date | null,
    status,
    startsOn: new Date("2025-01-01"),
    endsOn: null,
    monthlyRentCents: 100_000,
    unit: { name: String(index + 1) },
    tenants: [
      { assignedOn: null, removedOn: null, tenant: { id: 1, firstName: "Current", lastName: "Resident" } },
      {
        assignedOn: null,
        removedOn: new Date("2025-01-01"),
        tenant: { id: 2, firstName: "Former", lastName: "Resident" },
      },
    ],
    invoices: [{ dueOn: new Date("2020-01-01"), status: "overdue", amountCents: 500, balanceCents: 500 }],
  }));
  const property = {
    id: 1,
    legacyNotes: null,
    imageObjectKey: null,
    units: leases.map(({ unitId, unit }) => ({
      id: unitId,
      name: unit.name,
      archivedAt: null,
      bathrooms: null,
      amenities: [],
      utilities: [],
    })),
    maintenanceTickets: [],
    leases,
  };
  const caller = createCaller({
    property: {
      findMany: async ({ include }: { include: { leases: unknown } }) => {
        assert.ok(include.leases);
        return [property];
      },
      findFirst: async ({ include }: { include: { leases: unknown } }) => {
        assert.ok(include.leases);
        return property;
      },
    },
    invoice: { updateMany: async () => ({ count: 0 }) },
    lease: {
      update: async ({ where, data }: { where: { id: number }; data: { archivedAt: Date | null } }) => {
        const lease = leases.find((item) => item.id === where.id)!;
        lease.archivedAt = data.archivedAt;
        return { id: lease.id, archivedAt: lease.archivedAt };
      },
    },
  });
  for (const lease of leases) await caller.leases.archive({ id: lease.id });
  for (const result of [(await caller.properties.list())[0]!, (await caller.properties.byId({ id: 1 }))!]) {
    assert.deepEqual(result.leases, []);
    assert.deepEqual(result.leaseHistory.map((lease) => lease.id).sort(), [1, 2, 3]);
    assert.equal(result.occupiedUnits, 2);
  }
  const metrics = (await caller.properties.list())[0]!;
  assert.equal(metrics.monthlyRentCents, 200_000);
  assert.equal(metrics.amountOverdueCents, 1_500);
  await caller.leases.reactivate({ id: 2 });
  for (const result of [(await caller.properties.list())[0]!, (await caller.properties.byId({ id: 1 }))!]) {
    assert.deepEqual(
      result.leases.map((lease) => lease.id),
      [2],
    );
    assert.equal(result.leaseHistory.length, 3);
    assert.deepEqual(
      result.leases[0]?.tenants.map(({ id }) => id),
      [1],
    );
    assert.deepEqual(
      result.leaseHistory.find(({ id }) => id === 2)?.tenants.map(({ id }) => id),
      [1, 2],
    );
  }
});

test("renewal queue includes leases ending late on the final day of the window", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-21T18:00:00Z") });
  const caller = appRouter.createCaller({
    prisma: {
      lease: {
        findMany: async ({ where }: Prisma.LeaseFindManyArgs) => {
          assert.deepEqual(where?.AND, [
            {
              OR: [
                { endsOn: { gte: new Date("2026-12-21"), lt: new Date("2027-01-21") } },
                { amendmentEffectiveOn: { gt: new Date("2026-12-21") } },
              ],
            },
            { OR: [{ renewal: null }, { renewal: { archivedAt: { not: null } } }, { renewal: { status: "draft" } }] },
          ]);
          return [
            { id: 1, endsOn: new Date("2027-01-20T23:59:59Z"), property: null },
            { id: 2, endsOn: new Date("2027-01-21T00:00:00Z"), property: null },
          ];
        },
      },
    },
    session: { user: { id: 1, role: "administrator" } },
    organization: {
      organizationId: 7,
      organization: { timeZone: "UTC", leaseExpirationReminderDays: 30 },
    },
  } as unknown as Context);
  assert.deepEqual(await caller.leases.renewalQueue(), [
    { id: 1, endsOn: new Date("2027-01-20T23:59:59Z"), property: null },
  ]);
});
