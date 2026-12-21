import assert from "node:assert/strict";
import test from "node:test";
import type { Prisma, PrismaClient } from "@parcelis/db";
import { getPortfolioRentRoll } from "../../properties/portfolio-rent-roll";

const organization = { id: 42, timeZone: "America/Chicago", currencyCode: "USD" };

const coveredLease = {
  id: 1,
  startsOn: new Date("2026-11-01"),
  endsOn: null,
  amendmentEffectiveOn: null,
  billingResponsibility: "joint",
  continueMonthToMonthAfterEnd: false,
  tenants: [],
};

function invoice(leaseId: number, unitId: number | null, amountCents: number, paid = false) {
  return {
    leaseId,
    sourceKey: "rent:2026-12:joint",
    periodStartsOn: new Date("2026-12-01"),
    periodEndsOn: new Date("2026-12-31"),
    currencyCode: "USD",
    amountCents,
    balanceCents: paid ? amountCents - 1000 : amountCents,
    lease: { unitId },
    payments: paid ? [{ id: 1 }] : [],
    _count: { items: 1 },
  };
}

test("rent roll uses the billing month, counts distinct units, and checks unreversed payments", async () => {
  const prisma = {
    invoice: {
      findMany: async (args: Prisma.InvoiceFindManyArgs) => {
        assert.equal(args.where?.organizationId, organization.id);
        assert.deepEqual(args.where?.periodStartsOn, {
          gte: new Date("2026-12-01"),
          lt: new Date("2027-01-01"),
        });
        assert.deepEqual(args.where?.status, { not: "void" });
        return [invoice(1, 1, 1000), invoice(2, 1, 2500, true), invoice(3, 2, 4000), invoice(4, null, 700)];
      },
    },
    lease: { findMany: async () => [{ ...coveredLease, rentGeneratedThrough: null }] },
  } as unknown as PrismaClient;
  const result = await getPortfolioRentRoll(prisma, organization, true, new Date("2027-01-01T05:00:00Z"));
  assert.deepEqual(result, {
    month: "2026-12",
    incomplete: false,
    totals: [{ currency: "USD", cents: 8200, collectedCents: 1000 }],
    units: { scheduled: 2, paid: 1, hasUnassignedRent: true },
  });
});

test("rent roll rolls over at local midnight and redacts units when access is denied", async () => {
  const prisma = {
    invoice: {
      findMany: async (args: Prisma.InvoiceFindManyArgs) => {
        assert.deepEqual(args.where?.periodStartsOn, {
          gte: new Date("2027-01-01"),
          lt: new Date("2027-02-01"),
        });
        return [];
      },
    },
    lease: { findMany: async () => [] },
  } as unknown as PrismaClient;
  const result = await getPortfolioRentRoll(prisma, organization, false, new Date("2027-01-01T06:00:00Z"));
  assert.deepEqual(result, {
    month: "2027-01",
    incomplete: false,
    totals: [{ currency: "USD", cents: 0, collectedCents: 0 }],
    units: null,
  });
});

test("rent roll distinguishes an incomplete schedule from an empty month", async () => {
  const prisma = {
    invoice: { findMany: async () => [] },
    lease: {
      findMany: async () => [
        {
          ...coveredLease,
          endsOn: new Date("2027-01-15"),
          continueMonthToMonthAfterEnd: false,
          rentGeneratedThrough: new Date("2026-12-31"),
        },
      ],
    },
  } as unknown as PrismaClient;
  const result = await getPortfolioRentRoll(prisma, organization, true, new Date("2027-01-01T06:00:00Z"));
  assert.equal(result.incomplete, true);
});

test("a missing split invoice makes the rent roll incomplete even with a generation cursor", async () => {
  const tenant = (tenantId: number) => ({ tenantId, assignedOn: null, removedOn: null });
  const prisma = {
    invoice: {
      findMany: async () => [{ ...invoice(1, 1, 1000), sourceKey: "rent:2026-12:tenant:11" }],
    },
    lease: {
      findMany: async () => [
        {
          ...coveredLease,
          billingResponsibility: "individual",
          tenants: [tenant(11), tenant(12)],
          rentGeneratedThrough: new Date("2026-12-31"),
        },
      ],
    },
  } as unknown as PrismaClient;
  const result = await getPortfolioRentRoll(prisma, organization, true, new Date("2026-12-21T18:00:00Z"));
  assert.equal(result.incomplete, true);
});

test("saved rent coverage may span both a fixed term and its continuation", async () => {
  const prisma = {
    invoice: {
      findMany: async () => [
        { ...invoice(1, 1, 1000), periodEndsOn: new Date("2026-12-15") },
        {
          ...invoice(1, 1, 1000),
          sourceKey: "rent:2026-12:continuation:joint",
          periodStartsOn: new Date("2026-12-16"),
        },
      ],
    },
    lease: {
      findMany: async () => [
        {
          ...coveredLease,
          endsOn: new Date("2026-12-15"),
          continueMonthToMonthAfterEnd: true,
        },
      ],
    },
  } as unknown as PrismaClient;
  const result = await getPortfolioRentRoll(prisma, organization, true, new Date("2026-12-21T18:00:00Z"));
  assert.equal(result.incomplete, false);
});

test("splitting the lines of a saved rent charge keeps its period complete", async () => {
  const prisma = {
    invoice: { findMany: async () => [{ ...invoice(1, 1, 1000), _count: { items: 2 } }] },
    lease: { findMany: async () => [coveredLease] },
  } as unknown as PrismaClient;
  const result = await getPortfolioRentRoll(prisma, organization, true, new Date("2026-12-21T18:00:00Z"));
  assert.equal(result.incomplete, false);
  assert.equal(result.totals[0]?.cents, 1000);
});

for (const originalBilling of ["joint", "individual"] as const) {
  test(`protected final rent keeps the original ${originalBilling} billing identity`, async () => {
    const tenantIds = [11, 12];
    const currentBilling = originalBilling === "joint" ? "individual" : "joint";
    const prisma = {
      invoice: {
        findMany: async () =>
          originalBilling === "joint"
            ? [invoice(1, 1, 1000)]
            : [{ ...invoice(1, 1, 500), sourceKey: "rent:2026-12:tenant:11" }],
      },
      lease: {
        findMany: async () => [
          {
            ...coveredLease,
            endsOn: new Date("2026-12-20"),
            amendmentEffectiveOn: new Date("2026-11-01"),
            billingResponsibility: currentBilling,
            tenants: tenantIds.map((tenantId) => ({ tenantId, assignedOn: null, removedOn: null })),
          },
        ],
      },
      activityEvent: {
        findMany: async () => [
          { subjectId: 1, action: "lease.termination_recorded", metadata: { endsOn: "2026-12-20" } },
          {
            subjectId: 1,
            action: "lease.amended",
            metadata: { before: { billingResponsibility: originalBilling, tenantIds } },
          },
        ],
      },
    } as unknown as PrismaClient;
    const result = await getPortfolioRentRoll(prisma, organization, true, new Date("2026-12-21T18:00:00Z"));
    assert.equal(result.incomplete, originalBilling === "individual");
  });
}
