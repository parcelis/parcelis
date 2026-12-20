import assert from "node:assert/strict";
import test from "node:test";
import { inferRentGeneratedThrough } from "../rent-schedule-progress.js";
import { extendLeaseRentSchedule, startRentScheduleReconciler } from "../rent-schedule-reconciliation.js";
import { leaseRentReconciliationJobName } from "@parcelis/jobs";
import type { PrismaClient } from "@parcelis/db";
import type { Queue } from "bullmq";

const date = (value: string) => new Date(`${value}T00:00:00.000Z`);
const invoice = (month: string, start: string, end: string, suffix = "joint") => ({
  sourceKey: `rent:${month}:${suffix}`,
  periodStartsOn: date(start),
  periodEndsOn: date(end),
});

const base = {
  startsOn: date("2027-12-15"),
  billingResponsibility: "joint" as const,
  tenantIds: [1],
  amendments: [],
  invoices: [
    invoice("2027-12", "2027-12-15", "2027-12-31"),
    invoice("2028-01", "2028-01-01", "2028-01-31"),
    invoice("2028-02", "2028-02-01", "2028-02-29"),
  ],
};

test("infers progress only from complete contiguous calendar periods", () => {
  assert.deepEqual(inferRentGeneratedThrough(base), date("2028-02-29"));
});

test("does not infer progress through a missing or partial period", () => {
  assert.throws(
    () => inferRentGeneratedThrough({ ...base, invoices: [base.invoices[0]!, base.invoices[2]!] }),
    /Rent schedule has missing or conflicting invoices and needs review\.$/,
  );
  assert.throws(
    () =>
      inferRentGeneratedThrough({
        ...base,
        invoices: [...base.invoices.slice(0, 2), invoice("2028-02", "2028-02-01", "2028-02-15")],
      }),
    /Rent schedule has a partial or conflicting period and needs review\.$/,
  );
});

test("requires a complete set of individual invoice identities", () => {
  const input = {
    ...base,
    startsOn: date("2028-02-01"),
    billingResponsibility: "individual" as const,
    tenantIds: [2, 10],
    invoices: [
      invoice("2028-02", "2028-02-01", "2028-02-29", "tenant:2"),
      invoice("2028-02", "2028-02-01", "2028-02-29", "tenant:10"),
    ],
  };
  assert.deepEqual(inferRentGeneratedThrough(input), date("2028-02-29"));
  assert.throws(
    () => inferRentGeneratedThrough({ ...input, invoices: input.invoices.slice(0, 1) }),
    /Rent schedule has missing or conflicting invoices and needs review\.$/,
  );
});

test("reconstructs billing identities across recorded amendments", () => {
  const before = { billingResponsibility: "joint" as const, tenantIds: [1] };
  const after = { billingResponsibility: "individual" as const, tenantIds: [2] };
  const amended = {
    ...base,
    ...after,
    amendments: [{ effectiveOn: "2028-02-01", before, after }],
    invoices: [base.invoices[0]!, base.invoices[1]!, invoice("2028-02", "2028-02-01", "2028-02-29", "tenant:2")],
  };
  assert.deepEqual(inferRentGeneratedThrough(amended), date("2028-02-29"));
  assert.throws(
    () => inferRentGeneratedThrough({ ...amended, tenantIds: [3] }),
    /Rent schedule history needs review before automatic generation\.$/,
  );
});

test("requires review for unidentified history", () => {
  assert.throws(
    () => inferRentGeneratedThrough({ ...base, invoices: [{ ...base.invoices[0]!, sourceKey: null }] }),
    /Rent schedule has missing or conflicting invoices and needs review\.$/,
  );
});

test("startup schedules recurring reconciliation and scans PostgreSQL immediately", async () => {
  let scans = 0;
  let scheduled = "";
  const prisma = {
    lease: {
      findMany: async () => {
        scans += 1;
        return [];
      },
    },
  } as unknown as PrismaClient;
  const queue = {
    upsertJobScheduler: async (name: string) => {
      scheduled = name;
    },
  } as unknown as Queue;
  const stop = startRentScheduleReconciler(prisma, queue);
  await stop();
  assert.equal(scans, 1);
  assert.equal(scheduled, leaseRentReconciliationJobName);
});

test("up-to-date tracked schedules do not load invoice history", async () => {
  const tx = {
    lease: {
      findFirst: async () => ({
        id: 9,
        organizationId: 7,
        status: "active",
        termType: "month_to_month",
        endsOn: null,
        startsOn: date("2027-01-01"),
        propertyId: 1,
        monthlyRentCents: 100_000,
        billingResponsibility: "joint",
        rentCharge: { name: "Rent" },
        organization: { rentScheduleMonths: 1, timeZone: "UTC" },
        rentGeneratedThrough: date("2028-01-31"),
        rentGenerationFailure: null,
      }),
    },
    activityEvent: { findFirst: async () => null },
    invoice: {
      findMany: async () => assert.fail("Invoice history must not be loaded"),
      findFirst: async () => assert.fail("Invoice history must not be loaded"),
    },
  };
  const prisma = {
    $transaction: async (callback: (client: typeof tx) => unknown) => callback(tx),
  } as unknown as PrismaClient;
  assert.equal(await extendLeaseRentSchedule(prisma, 7, 9, date("2028-01-15")), false);
});
