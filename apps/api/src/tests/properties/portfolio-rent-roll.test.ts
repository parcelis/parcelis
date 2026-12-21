import assert from "node:assert/strict";
import test from "node:test";
import type { Prisma, PrismaClient } from "@parcelis/db";
import { getPortfolioRentRoll } from "../../properties/portfolio-rent-roll";

const organization = { id: 42, timeZone: "America/Chicago", currencyCode: "USD" };

function invoice(unitId: number | null, amountCents: number, paid = false) {
  return {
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
        return [invoice(1, 1000), invoice(1, 2500, true), invoice(2, 4000), invoice(null, 700)];
      },
    },
    lease: { findMany: async () => [{ endsOn: null, rentGeneratedThrough: new Date("2026-12-31") }] },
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
