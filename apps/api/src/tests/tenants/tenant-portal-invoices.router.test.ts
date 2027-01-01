import assert from "node:assert/strict";
import test from "node:test";
import { TRPCError } from "@trpc/server";
import type { Context } from "../../router/context";
import { appRouter } from "../../router/app.router";

function tenantCaller(prisma: unknown, accountId = 7) {
  return appRouter.createCaller({
    prisma,
    tenantSession: { accountId, name: "Portal Tenant" },
    transport: "trpc",
  } as unknown as Context);
}

test("tenant portal overview offers each lease with a payable invoice even when archived", async () => {
  const term = {
    startsOn: new Date("2025-01-01"),
    endsOn: new Date("2025-12-31"),
    termType: "fixed",
  };
  const current = { ...term, id: 10 };
  const archived = { ...term, id: 20 };
  const caller = tenantCaller({
    tenant: { findMany: async () => [] },
    lease: {
      findMany: async () => [
        { ...current, organization: { timeZone: "UTC", currencyCode: "USD" }, invoices: [], tenants: [] },
      ],
    },
    invoice: {
      findMany: async ({ where, select }: { where: unknown; select: { leaseId?: boolean; lease?: unknown } }) => {
        assert.deepEqual(where, {
          recipients: { some: { tenant: { portalAccountId: 7, accountStatus: "activated", archivedAt: null } } },
          status: { in: ["open", "overdue"] },
          balanceCents: { gt: 0 },
        });
        assert.equal(select.leaseId, true);
        assert.deepEqual(select.lease, { select: { id: true, startsOn: true, endsOn: true, termType: true } });
        return [archived, archived, current].map((lease, index) => ({
          id: index + 1,
          leaseId: lease.id,
          lease,
          invoiceNumber: index + 100,
          balanceCents: 1000,
          currencyCode: "USD",
          dueOn: new Date("2099-01-01"),
          organization: { timeZone: "UTC" },
        }));
      },
    },
  });

  const { leases, payableInvoices, payableInvoiceLeaseOptions } = await caller.tenantPortal.overview();
  assert.deepEqual(
    payableInvoices.map(({ leaseId }) => leaseId),
    [20, 20, 10],
  );
  assert.deepEqual(payableInvoiceLeaseOptions, [current, archived]);
  assert.deepEqual(
    leases.map(({ id }) => id),
    [10],
  );
});

test("tenant portal lease summaries count visible payments and outstanding balances by currency", async () => {
  let leaseQuery: { where: unknown; select: { invoices: unknown } } | undefined;
  const caller = tenantCaller({
    tenant: { findMany: async () => [] },
    invoice: { findMany: async () => [] },
    lease: {
      findMany: async (query: NonNullable<typeof leaseQuery>) => {
        leaseQuery = query;
        return [
          {
            id: 1,
            currencyCode: null,
            monthlyRentCents: 120_000,
            rentDueDay: 5,
            organization: { currencyCode: "USD", timeZone: "UTC" },
            invoices: [
              {
                amountCents: 30_000,
                balanceCents: 10_000,
                currencyCode: "USD",
                dueOn: new Date("2000-01-01"),
                status: "open",
                isSecurityDeposit: true,
              },
              {
                amountCents: 15_000,
                balanceCents: 15_000,
                currencyCode: "USD",
                dueOn: new Date("2099-01-01"),
                status: "open",
                isSecurityDeposit: false,
              },
              {
                amountCents: 10_000,
                balanceCents: 0,
                currencyCode: "USD",
                dueOn: new Date("2000-01-01"),
                status: "paid",
                isSecurityDeposit: true,
              },
              {
                amountCents: 5_000,
                balanceCents: 3_000,
                currencyCode: "EUR",
                dueOn: new Date("2000-01-01"),
                status: "overdue",
                isSecurityDeposit: true,
              },
            ],
          },
        ];
      },
    },
  });

  const { leases } = await caller.tenantPortal.overview();
  const tenant = { portalAccountId: 7, accountStatus: "activated", archivedAt: null };
  assert.deepEqual(leaseQuery?.where, {
    tenants: { some: { tenant } },
    archivedAt: null,
    status: { not: "draft" },
  });
  assert.deepEqual(leaseQuery?.select.invoices, {
    where: { status: { not: "void" }, recipients: { some: { tenant } } },
    select: {
      amountCents: true,
      balanceCents: true,
      currencyCode: true,
      dueOn: true,
      status: true,
      isSecurityDeposit: true,
    },
  });
  assert.deepEqual(leases, [
    {
      id: 1,
      currencyCode: "USD",
      monthlyRentCents: 120_000,
      rentDueDay: 5,
      depositCollectedCents: 30_000,
      paymentTotals: [
        { currencyCode: "USD", paidCents: 30_000, overdueCents: 10_000, outstandingCents: 25_000 },
        { currencyCode: "EUR", paidCents: 2_000, overdueCents: 3_000, outstandingCents: 3_000 },
      ],
      property: null,
      coTenants: [],
    },
  ]);
});

test("tenant portal property details return current co-tenant names only to current residents", async () => {
  const member = {
    assignedOn: null,
    removedOn: null,
    priorPeriods: [],
    tenant: { firstName: "Alex", lastName: "Jones", portalAccountId: 7 },
  };
  const renters = [
    member,
    { ...member, tenant: { firstName: "Sam", lastName: "Lee", portalAccountId: null } },
    {
      ...member,
      removedOn: new Date("2000-01-01"),
      tenant: { firstName: "Pat", lastName: "Smith", portalAccountId: null },
    },
  ];
  const lease = {
    id: 1,
    status: "active",
    organization: { currencyCode: "USD", timeZone: "UTC" },
    property: { name: "Maple House", line1: "100 First Street", imageObjectKey: null },
    invoices: [],
    tenants: renters,
  };
  const caller = tenantCaller({
    tenant: { findMany: async () => [] },
    invoice: { findMany: async () => [] },
    lease: {
      findMany: async () => [
        lease,
        { ...lease, id: 2, tenants: [{ ...member, removedOn: new Date("2000-01-01") }, ...renters.slice(1)] },
        { ...lease, id: 3, status: "ended" },
      ],
    },
  });

  const { leases } = await caller.tenantPortal.overview();
  assert.deepEqual(leases[0]?.property, { name: "Maple House", line1: "100 First Street", imageUrl: null });
  assert.deepEqual(leases[0]?.coTenants, ["Sam Lee"]);
  assert.deepEqual(leases[0]?.paymentTotals, []);
  assert.deepEqual(leases[1]?.coTenants, []);
  assert.deepEqual(leases[2]?.coTenants, []);
  assert.equal("tenants" in leases[0]!, false);
});

test("tenant portal invoice list scopes to invoices for linked tenant profiles", async () => {
  let capturedWhere: unknown;
  const caller = tenantCaller({
    invoice: {
      findMany: async ({ where }: { where: unknown }) => {
        capturedWhere = where;
        return [
          {
            id: 4,
            invoiceNumber: 1,
            currencyCode: "USD",
            dueOn: new Date("2099-01-01T00:00:00.000Z"),
            periodStartsOn: new Date("2099-01-01T00:00:00.000Z"),
            periodEndsOn: new Date("2099-01-31T00:00:00.000Z"),
            amountCents: 10_000,
            balanceCents: 5_000,
            status: "open",
            isSecurityDeposit: false,
            createdAt: new Date("2026-12-01T00:00:00.000Z"),
            organization: { timeZone: "UTC" },
            property: { id: 3, name: "Maple House" },
            lease: { unit: { name: "101" } },
          },
        ];
      },
    },
  });

  const invoices = await caller.tenantPortal.invoices();

  assert.deepEqual(capturedWhere, {
    recipients: { some: { tenant: { portalAccountId: 7, accountStatus: "activated", archivedAt: null } } },
  });
  assert.equal(invoices.length, 1);
  assert.equal(invoices[0]!.status, "open");
  assert.equal(invoices[0]!.lease.unitLabel, "101");
  assert.equal("organization" in invoices[0]!, false);
});

test("tenant portal invoice detail and PDF are scoped to the requesting tenant account", async () => {
  const whereQueries: unknown[] = [];
  const caller = tenantCaller({
    invoice: {
      findFirst: async ({ where }: { where: unknown }) => {
        whereQueries.push(where);
        return null;
      },
    },
  });

  assert.equal(await caller.tenantPortal.invoiceById({ id: 4 }), null);
  await assert.rejects(caller.tenantPortal.invoicePdf({ id: 4 }), (error: unknown) => {
    return error instanceof TRPCError && error.code === "NOT_FOUND";
  });
  assert.equal(whereQueries.length, 2);
  for (const where of whereQueries) {
    assert.deepEqual(where, {
      id: 4,
      recipients: { some: { tenant: { portalAccountId: 7, accountStatus: "activated", archivedAt: null } } },
    });
  }
});
