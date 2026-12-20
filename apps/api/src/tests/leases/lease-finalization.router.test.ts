import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "@parcelis/db";
import { appRouter } from "../../router/app.router";
import type { Context } from "../../router/context";
import { withLeaseSelectionQueries } from "./lease-selection-fixture";

function createCaller(prisma: unknown) {
  return appRouter.createCaller({
    prisma,
    session: { user: { id: 1, role: "administrator" } },
    organization: { organizationId: 7 },
  } as unknown as Context);
}

function calendarDay(offset: number) {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + offset));
}

function draft(startsOn: Date) {
  return {
    id: 9,
    organizationId: 7,
    status: "draft",
    revision: 4,
    archivedAt: null,
    propertyId: 2,
    unitId: 3,
    termType: "fixed",
    startsOn,
    endsOn: new Date(Date.UTC(startsOn.getUTCFullYear(), startsOn.getUTCMonth() + 2, 0)),
    monthlyRentCents: 10000,
    securityDepositCents: 0,
    rentDueDay: 1,
    continueMonthToMonthAfterEnd: false,
    billingResponsibility: "joint",
    allowPartialPayments: true,
    tenants: [{ tenantId: 11, rentShareCents: null, depositShareCents: null }],
  };
}

type ExistingLease = { startsOn: Date; endsOn: Date | null; status: string; continueMonthToMonthAfterEnd?: boolean };

function createDatabase(
  start: Date,
  overlap = false,
  overrides: Record<string, unknown> = {},
  existingLease?: ExistingLease,
  predecessorOccupiedUnits = 1,
  timeZone = "UTC",
  invoiceFailureAt?: number,
  simulateConcurrentFinalization = false,
  sourceLease?: Record<string, unknown>,
  otherUnitDraft = false,
) {
  const lease = { ...draft(start), ...overrides };
  let created = false;
  let currentStatus = lease.status;
  let generatedThrough: Date | null = null;
  let previousStatus = existingLease?.status;
  let occupiedIncrements = 0;
  let occupiedUnits = existingLease ? predecessorOccupiedUnits : 0;
  let outboxWrites = 0;
  let activationAt: Date | undefined;
  let eventPayload: { organizationId: number; leaseId: number; activateAt: string } | undefined;
  let invoiceWrites = 0;
  const invoiceRows: Record<string, unknown>[] = [];
  const recipientRows: Array<{ organizationId: number; invoiceId: number; tenantId: number }> = [];
  const itemRows: Record<string, unknown>[] = [];
  const activityRows: Record<string, unknown>[] = [];
  const tx = {
    lease: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        assert.equal(where.organizationId, 7);
        if (where.unitId) {
          assert.deepEqual(where.id, { not: lease.id });
          if (where.status === "draft") return otherUnitDraft ? { id: 31 } : null;
          if (where.endsOn) {
            assert.deepEqual(where.endsOn, { lt: lease.startsOn });
            return existingLease?.endsOn &&
              existingLease.endsOn < lease.startsOn &&
              ["active", "notice"].includes(previousStatus ?? "")
              ? { id: 30, status: previousStatus, propertyId: 2 }
              : null;
          }
          assert.deepEqual(where.status, { in: ["active", "notice", "scheduled"] });
          const firstDay = new Date(lease.startsOn.toISOString().slice(0, 10));
          const afterLastDay =
            lease.endsOn && !lease.continueMonthToMonthAfterEnd
              ? new Date(
                  Date.UTC(lease.endsOn.getUTCFullYear(), lease.endsOn.getUTCMonth(), lease.endsOn.getUTCDate() + 1),
                )
              : null;
          assert.deepEqual(where.startsOn, afterLastDay ? { lt: afterLastDay } : undefined);
          assert.deepEqual(where.OR, [
            { endsOn: null },
            { continueMonthToMonthAfterEnd: true },
            { endsOn: { gte: firstDay } },
          ]);
          if (overlap) return { id: 30 };
          if (!existingLease) return null;
          const startsBeforeEnd = !afterLastDay || existingLease.startsOn < afterLastDay;
          const endsAfterStart =
            existingLease.continueMonthToMonthAfterEnd || !existingLease.endsOn || existingLease.endsOn >= firstDay;
          const eligibleStatus = ["active", "notice", "scheduled"].includes(previousStatus ?? "");
          return startsBeforeEnd && endsAfterStart && eligibleStatus ? { id: 30 } : null;
        }
        if (where.id === lease.id) return { ...lease, status: currentStatus, revision: created ? 5 : 4 };
        if (sourceLease && where.id === sourceLease.id) return sourceLease;
        return null;
      },
      findMany: async () => [],
      create: async () => {
        throw new Error("Finalization must not create another lease.");
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: { id: number; organizationId: number; status?: string; revision?: number };
        data: { status: string; rentGeneratedThrough?: Date | null };
      }) => {
        if (where.id === 30) {
          assert.deepEqual(where, { id: 30, organizationId: 7, status: previousStatus });
          assert.deepEqual(data, { status: "ended" });
          previousStatus = data.status;
          return { count: 1 };
        }
        assert.equal(where.id, 9);
        assert.equal(where.organizationId, 7);
        assert.equal(where.revision, 4);
        currentStatus = data.status;
        generatedThrough = data.rentGeneratedThrough ?? null;
        created = true;
        return { count: 1 };
      },
      findFirstOrThrow: async () => ({ ...lease, status: currentStatus, revision: 5 }),
    },
    property: {
      findFirstOrThrow: async () => ({ id: 2 }),
      update: async () => {
        occupiedIncrements += 1;
        occupiedUnits += 1;
        return { id: 2 };
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: { id: number; organizationId: number; occupiedUnits: { gt: number } };
        data: { occupiedUnits: { decrement: number } };
      }) => {
        assert.deepEqual(where, { id: 2, organizationId: 7, occupiedUnits: { gt: 0 } });
        assert.deepEqual(data, { occupiedUnits: { decrement: 1 } });
        if (occupiedUnits <= 0) return { count: 0 };
        occupiedIncrements -= 1;
        occupiedUnits -= 1;
        return { count: 1 };
      },
    },
    unit: { findFirstOrThrow: async () => ({ id: 3 }) },
    organization: { findUniqueOrThrow: async () => ({ timeZone }) },
    tenant: { findMany: async () => lease.tenants.map(({ tenantId }) => ({ id: tenantId })) },
    outboxEvent: {
      createMany: async ({
        data,
      }: {
        data: { payload: { organizationId: number; leaseId: number; activateAt: string }; availableAt?: Date };
      }) => {
        outboxWrites += 1;
        assert.equal(data.availableAt, undefined);
        eventPayload = data.payload;
        activationAt = new Date(data.payload.activateAt);
        return { count: 1 };
      },
      findUniqueOrThrow: async () => ({
        eventType: "lease.activate",
        schemaVersion: 1,
        payload: eventPayload,
      }),
    },
    invoiceCharge: {
      findFirst: async ({ where }: { where: { organizationId: number; isDefault: boolean } }) => {
        assert.equal(where.organizationId, 7);
        assert.equal(where.isDefault, true);
        return { id: 5, name: "Rent", description: "Monthly rent" };
      },
    },
    invoice: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        invoiceWrites += 1;
        if (invoiceWrites === invoiceFailureAt) throw new Error("Invoice write failed.");
        if (invoiceWrites === 1 && simulateConcurrentFinalization) {
          currentStatus = "active";
          created = true;
          invoiceRows.push(data);
          throw new Prisma.PrismaClientKnownRequestError("Invoice already exists.", {
            code: "P2002",
            clientVersion: "7.10.0",
          });
        }
        invoiceRows.push(data);
        return { id: invoiceWrites, invoiceNumber: invoiceWrites, organizationId: 7, propertyId: 2, items: [] };
      },
      findFirst: async () => null,
      findMany: async ({ where }: { where: { leaseId: number; isSecurityDeposit?: boolean } }) => {
        if (sourceLease && where.leaseId === sourceLease.id && where.isSecurityDeposit) return [{ id: 70 }];
        return [];
      },
      aggregate: async ({ where }: { where: Record<string, unknown> }) => {
        assert.deepEqual(where, {
          organizationId: 7,
          leaseId: 9,
          billingRevision: 1,
          sourceKey: { startsWith: "rent:" },
        });
        return {
          _count: { _all: invoiceRows.length },
          _sum: { amountCents: invoiceRows.reduce((total, row) => total + Number(row.amountCents), 0) },
        };
      },
    },
    invoiceRecipient: {
      createMany: async ({
        data,
      }: {
        data: Array<{ organizationId: number; invoiceId: number; tenantId: number }>;
      }) => {
        recipientRows.push(...data);
        return { count: data.length };
      },
    },
    invoiceItem: {
      createMany: async ({ data }: { data: Record<string, unknown>[] }) => {
        itemRows.push(...data);
        return { count: data.length };
      },
    },
    activityEvent: {
      findFirst: async ({ where }: { where: { organizationId: number; subjectId: number; action: string } }) => {
        assert.equal(where.organizationId, 7);
        assert.ok(where.subjectId === 9 || (sourceLease && where.subjectId === sourceLease.id));
        for (let index = activityRows.length - 1; index >= 0; index -= 1) {
          const row = activityRows[index];
          if (row?.action === where.action) return row;
        }
        return null;
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        activityRows.push(data);
        return { id: activityRows.length };
      },
    },
  };
  const prisma = {
    $transaction: async (callback: (client: typeof tx) => Promise<unknown>) => callback(withLeaseSelectionQueries(tx)),
  };
  return {
    caller: createCaller(prisma),
    counts: () => ({ occupiedIncrements, outboxWrites }),
    invoiceWrites: () => invoiceWrites,
    invoiceRows: () => invoiceRows,
    recipientRows: () => recipientRows,
    itemRows: () => itemRows,
    activityRows: () => activityRows,
    status: () => currentStatus,
    previousStatus: () => previousStatus,
    activationAt: () => activationAt,
    generatedThrough: () => generatedThrough,
  };
}

test("finalizes today's draft in place and increments occupancy once", async () => {
  const start = calendarDay(0);
  const { caller, counts, activityRows } = createDatabase(start);
  const input = { leaseId: 9, expectedRevision: 4 };
  const first = await caller.leases.finalizeDraft(input);
  const repeated = await caller.leases.finalizeDraft(input);
  assert.equal(first.id, 9);
  assert.equal(first.status, "active");
  assert.equal(repeated.id, 9);
  assert.deepEqual(counts(), { occupiedIncrements: 1, outboxWrites: 0 });
  assert.deepEqual(
    activityRows()
      .filter(({ action }) => action === "lease.activated")
      .map(({ metadata }) => metadata),
    [{ previousStatus: "draft", nextStatus: "active", startsOn: start.toISOString().slice(0, 10) }],
  );
});

test("rejects a partial deposit on a draft that requires payment in full", async () => {
  const start = calendarDay(0);
  const { caller, invoiceWrites, counts, status } = createDatabase(start, false, {
    securityDepositCents: 10_000,
    allowPartialPayments: false,
    depositTerms: [
      {
        tenantId: null,
        dueOn: start.toISOString().slice(0, 10),
        payment: {
          amountCents: 5_000,
          paidByTenantId: 11,
          paidOn: start.toISOString().slice(0, 10),
          paymentMethod: "cash",
        },
      },
    ],
  });
  await assert.rejects(caller.leases.finalizeDraft({ leaseId: 9, expectedRevision: 4 }), {
    code: "BAD_REQUEST",
    message: /paid in full/,
  });
  assert.equal(invoiceWrites(), 0);
  assert.deepEqual(counts(), { occupiedIncrements: 0, outboxWrites: 0 });
  assert.equal(status(), "draft");
});

test("records the effective start date when a past draft becomes active", async () => {
  const start = calendarDay(-10);
  const { caller, activityRows } = createDatabase(start);
  await caller.leases.finalizeDraft({ leaseId: 9, expectedRevision: 4 });
  assert.deepEqual(
    activityRows()
      .filter(({ action }) => action === "lease.activated")
      .map(({ metadata }) => metadata),
    [{ previousStatus: "draft", nextStatus: "active", startsOn: start.toISOString().slice(0, 10) }],
  );
});

test("finalizes a future draft as scheduled and records one activation event", async () => {
  const { caller, counts, invoiceWrites, activityRows } = createDatabase(calendarDay(10));
  const input = { leaseId: 9, expectedRevision: 4 };
  const first = await caller.leases.finalizeDraft(input);
  const scheduledInvoiceCount = invoiceWrites();
  await caller.leases.finalizeDraft(input);
  assert.equal(first.status, "scheduled");
  assert.deepEqual(counts(), { occupiedIncrements: 0, outboxWrites: 1 });
  assert.ok(scheduledInvoiceCount > 0);
  assert.equal(invoiceWrites(), scheduledInvoiceCount);
  assert.equal(activityRows().filter(({ action }) => action === "lease.activated").length, 0);
});

test("schedules activation at the organization's local midnight", async () => {
  const start = calendarDay(10);
  const { caller, activationAt } = createDatabase(start, false, {}, undefined, 1, "Asia/Tokyo");
  await caller.leases.finalizeDraft({ leaseId: 9, expectedRevision: 4 });
  assert.equal(activationAt()?.getTime(), start.getTime() - 9 * 60 * 60 * 1000);
});

test("rejects overlapping dates without changing the draft", async () => {
  const { caller, counts } = createDatabase(calendarDay(0), true);
  await assert.rejects(caller.leases.finalizeDraft({ leaseId: 9, expectedRevision: 4 }), {
    code: "CONFLICT",
  });
  assert.deepEqual(counts(), { occupiedIncrements: 0, outboxWrites: 0 });
});

test("rejects an incomplete draft and preserves its data", async () => {
  const { caller, counts } = createDatabase(calendarDay(0), false, { monthlyRentCents: null });
  await assert.rejects(caller.leases.finalizeDraft({ leaseId: 9, expectedRevision: 4 }), {
    code: "BAD_REQUEST",
    message: /Residents and billing/,
  });
  assert.deepEqual(counts(), { occupiedIncrements: 0, outboxWrites: 0 });
});

test("finalizes individual billing when saved tenant shares total the rent and deposit", async () => {
  const dueOn = calendarDay(0).toISOString().slice(0, 10);
  const tenants = [
    { tenantId: 11, rentShareCents: 4000, depositShareCents: 400 },
    { tenantId: 12, rentShareCents: 6000, depositShareCents: 600 },
  ];
  const { caller, invoiceRows, recipientRows } = createDatabase(calendarDay(0), false, {
    billingResponsibility: "individual",
    securityDepositCents: 1000,
    depositTerms: tenants.map(({ tenantId }) => ({ tenantId, dueOn, payment: null })),
    tenants,
  });

  const lease = await caller.leases.finalizeDraft({ leaseId: 9, expectedRevision: 4 });
  assert.equal(lease.status, "active");
  assert.deepEqual(
    invoiceRows()
      .filter(({ isSecurityDeposit }) => isSecurityDeposit)
      .map(({ tenantId, amountCents, sourceKey }) => ({ tenantId, amountCents, sourceKey })),
    [
      { tenantId: 11, amountCents: 400, sourceKey: "deposit:11" },
      { tenantId: 12, amountCents: 600, sourceKey: "deposit:12" },
    ],
  );
  assert.deepEqual(
    invoiceRows()
      .slice(0, 2)
      .map(({ tenantId }, index) => ({
        tenantId,
        recipients: recipientRows().filter(({ invoiceId }) => invoiceId === index + 1),
      })),
    [
      { tenantId: 11, recipients: [{ organizationId: 7, invoiceId: 1, tenantId: 11 }] },
      { tenantId: 12, recipients: [{ organizationId: 7, invoiceId: 2, tenantId: 12 }] },
    ],
  );
});

test("rejects individual billing when saved tenant shares do not total the lease rent", async () => {
  const { caller, counts } = createDatabase(calendarDay(0), false, {
    billingResponsibility: "individual",
    tenants: [
      { tenantId: 11, rentShareCents: 4000, depositShareCents: 400 },
      { tenantId: 12, rentShareCents: 5000, depositShareCents: 600 },
    ],
  });

  await assert.rejects(caller.leases.finalizeDraft({ leaseId: 9, expectedRevision: 4 }), {
    code: "BAD_REQUEST",
    message: /Tenant rent allocations must equal the monthly rent/,
  });
  assert.deepEqual(counts(), { occupiedIncrements: 0, outboxWrites: 0 });
});

test("rejects stale draft revisions", async () => {
  const { caller, counts } = createDatabase(calendarDay(0));
  await assert.rejects(caller.leases.finalizeDraft({ leaseId: 9, expectedRevision: 3 }), {
    code: "CONFLICT",
  });
  assert.deepEqual(counts(), { occupiedIncrements: 0, outboxWrites: 0 });
});

test("rejects a discarded draft", async () => {
  const { caller, counts } = createDatabase(calendarDay(0), false, { archivedAt: new Date() });
  await assert.rejects(caller.leases.finalizeDraft({ leaseId: 9, expectedRevision: 4 }), {
    code: "NOT_FOUND",
  });
  assert.deepEqual(counts(), { occupiedIncrements: 0, outboxWrites: 0 });
});

test("rejects a lease outside the draft state", async () => {
  const { caller, counts } = createDatabase(calendarDay(0), false, { status: "notice" });
  await assert.rejects(caller.leases.finalizeDraft({ leaseId: 9, expectedRevision: 4 }), {
    code: "CONFLICT",
  });
  assert.deepEqual(counts(), { occupiedIncrements: 0, outboxWrites: 0 });
});

test("allows a lease starting after the previous lease ends", async () => {
  const start = calendarDay(10);
  const { caller } = createDatabase(
    start,
    false,
    {},
    {
      startsOn: calendarDay(-30),
      endsOn: calendarDay(9),
      status: "active",
    },
  );
  const lease = await caller.leases.finalizeDraft({ leaseId: 9, expectedRevision: 4 });
  assert.equal(lease.status, "scheduled");
});

test("immediate finalization ends an expired predecessor and transfers occupancy", async () => {
  const start = calendarDay(0);
  const { caller, counts, previousStatus } = createDatabase(
    start,
    false,
    {},
    { startsOn: calendarDay(-30), endsOn: calendarDay(-1), status: "active" },
  );
  const lease = await caller.leases.finalizeDraft({ leaseId: 9, expectedRevision: 4 });
  assert.equal(lease.status, "active");
  assert.equal(previousStatus(), "ended");
  assert.deepEqual(counts(), { occupiedIncrements: 0, outboxWrites: 0 });
});

test("immediate finalization rejects inconsistent predecessor occupancy", async () => {
  const start = calendarDay(0);
  const { caller, counts } = createDatabase(
    start,
    false,
    {},
    { startsOn: calendarDay(-30), endsOn: calendarDay(-1), status: "active" },
    0,
  );
  await assert.rejects(caller.leases.finalizeDraft({ leaseId: 9, expectedRevision: 4 }), /occupancy is inconsistent/);
  assert.deepEqual(counts(), { occupiedIncrements: 0, outboxWrites: 0 });
});

test("rejects overlap with an open-ended lease", async () => {
  const start = calendarDay(10);
  const { caller, counts } = createDatabase(
    start,
    false,
    {},
    {
      startsOn: calendarDay(-30),
      endsOn: null,
      status: "notice",
    },
  );
  await assert.rejects(caller.leases.finalizeDraft({ leaseId: 9, expectedRevision: 4 }), {
    code: "CONFLICT",
  });
  assert.deepEqual(counts(), { occupiedIncrements: 0, outboxWrites: 0 });
});

test("rejects overlap with a scheduled lease", async () => {
  const start = calendarDay(10);
  const { caller } = createDatabase(
    start,
    false,
    {},
    {
      startsOn: calendarDay(20),
      endsOn: calendarDay(50),
      status: "scheduled",
    },
  );
  await assert.rejects(caller.leases.finalizeDraft({ leaseId: 9, expectedRevision: 4 }), {
    code: "CONFLICT",
  });
});

test("finalization creates the complete rent schedule once", async () => {
  const start = calendarDay(0);
  const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 12, 0));
  const { caller, invoiceWrites, invoiceRows, itemRows, activityRows } = createDatabase(start, false, { endsOn: end });
  const input = { leaseId: 9, expectedRevision: 4 };

  const first = await caller.leases.finalizeDraft(input);
  const repeated = await caller.leases.finalizeDraft(input);

  assert.equal(invoiceWrites(), 12);
  const rentTotalCents = invoiceRows().reduce((total, row) => total + Number(row.amountCents), 0);
  assert.deepEqual(first.invoiceSummary, { invoiceCount: 12, rentTotalCents });
  assert.deepEqual(repeated.invoiceSummary, first.invoiceSummary);
  assert.deepEqual(
    activityRows()
      .filter(({ action }) => action === "lease.finalized")
      .map(({ metadata }) => metadata),
    [{ invoiceCount: 12, rentTotalCents, billingRevision: 1, expectedRevision: input.expectedRevision }],
  );
  assert.equal(invoiceRows()[0]?.sourceKey, `rent:${start.toISOString().slice(0, 7)}:joint`);
  assert.equal(invoiceRows()[0]?.billingRevision, 1);
  assert.equal(invoiceRows()[0]?.amountCents, invoiceRows()[0]?.balanceCents);
  assert.deepEqual(itemRows()[0], {
    invoiceId: 1,
    item: "Rent",
    description: "Monthly rent",
    quantity: 1,
    rateCents: invoiceRows()[0]?.amountCents,
    amountCents: invoiceRows()[0]?.amountCents,
  });
});

test("month-to-month finalization creates twelve initial rent invoices", async () => {
  const { caller, invoiceRows, generatedThrough } = createDatabase(calendarDay(0), false, {
    termType: "month_to_month",
    endsOn: null,
  });

  await caller.leases.finalizeDraft({ leaseId: 9, expectedRevision: 4 });

  assert.equal(invoiceRows().length, 12);
  assert.deepEqual(generatedThrough(), invoiceRows().at(-1)?.periodEndsOn);
});

test("a failed invoice write leaves the draft unchanged", async () => {
  const { caller, counts, status } = createDatabase(calendarDay(0), false, {}, undefined, 1, "UTC", 2);

  await assert.rejects(caller.leases.finalizeDraft({ leaseId: 9, expectedRevision: 4 }), /Invoice write failed/);

  assert.equal(status(), "draft");
  assert.deepEqual(counts(), { occupiedIncrements: 0, outboxWrites: 0 });
});

test("renewal carry-over skips the deposit charge and records the carried deposit", async () => {
  const start = calendarDay(0);
  const sourceLease = {
    id: 20,
    organizationId: 7,
    propertyId: 2,
    unitId: 3,
    status: "notice",
    archivedAt: null,
    termType: "fixed",
    startsOn: calendarDay(-30),
    endsOn: calendarDay(-1),
    continueMonthToMonthAfterEnd: false,
    securityDepositCents: 25_000,
  };
  const { caller, invoiceRows, activityRows } = createDatabase(
    start,
    false,
    {
      renewedFromId: 20,
      renewalDepositTreatment: "carry_over",
      securityDepositCents: 25_000,
      tenants: [{ tenantId: 11, rentShareCents: null, depositShareCents: 25_000 }],
    },
    undefined,
    1,
    "UTC",
    undefined,
    false,
    sourceLease,
  );

  const lease = await caller.leases.finalizeDraft({
    leaseId: 9,
    expectedRevision: 4,
    renewalReason: "Residents staying another term",
    confirmResidentsStaying: true,
  });

  assert.equal(lease.status, "active");
  assert.equal(
    invoiceRows().some((row) => row.isSecurityDeposit === true),
    false,
  );
  const sourceFinalized = activityRows().find(
    (row) => row.action === "lease.renewal_finalized" && row.subjectId === 20,
  );
  const successorFinalized = activityRows().find((row) => row.action === "lease.finalized" && row.subjectId === 9);
  for (const event of [sourceFinalized, successorFinalized]) {
    assert.ok(event);
    const metadata = event.metadata as Record<string, unknown>;
    assert.equal(metadata.depositTreatment, "carry_over");
    assert.equal(metadata.carriedDepositCents, 25_000);
    assert.deepEqual(metadata.sourceDepositInvoiceIds, [70]);
  }
});

test("renewal new deposit charge requires confirmation and creates a deposit invoice", async () => {
  const start = calendarDay(0);
  const dueOn = start.toISOString().slice(0, 10);
  const sourceLease = {
    id: 20,
    organizationId: 7,
    propertyId: 2,
    unitId: 3,
    status: "notice",
    archivedAt: null,
    termType: "fixed",
    startsOn: calendarDay(-30),
    endsOn: calendarDay(-1),
    continueMonthToMonthAfterEnd: false,
    securityDepositCents: 25_000,
  };
  const { caller, invoiceRows } = createDatabase(
    start,
    false,
    {
      renewedFromId: 20,
      renewalDepositTreatment: "new_charge",
      securityDepositCents: 5_000,
      depositTerms: [{ tenantId: null, dueOn, payment: null }],
      tenants: [{ tenantId: 11, rentShareCents: null, depositShareCents: null }],
    },
    undefined,
    1,
    "UTC",
    undefined,
    false,
    sourceLease,
  );
  const input = {
    leaseId: 9,
    expectedRevision: 4,
    renewalReason: "New deposit terms",
    confirmResidentsStaying: true,
  };

  await assert.rejects(caller.leases.finalizeDraft(input), {
    code: "BAD_REQUEST",
    message: /Confirm the new deposit charge/,
  });
  await caller.leases.finalizeDraft({ ...input, confirmRenewalDeposit: true });
  assert.equal(
    invoiceRows()
      .filter((row) => row.isSecurityDeposit === true)
      .map((row) => row.sourceKey)
      .join(","),
    "deposit:joint",
  );
});

test("renewal from notice requires the residents-staying confirmation", async () => {
  const start = calendarDay(0);
  const sourceLease = {
    id: 20,
    organizationId: 7,
    propertyId: 2,
    unitId: 3,
    status: "notice",
    archivedAt: null,
    termType: "fixed",
    startsOn: calendarDay(-30),
    endsOn: calendarDay(-1),
    continueMonthToMonthAfterEnd: false,
    securityDepositCents: 0,
  };
  const { caller } = createDatabase(
    start,
    false,
    {
      renewedFromId: 20,
      renewalDepositTreatment: null,
      tenants: [{ tenantId: 11, rentShareCents: null, depositShareCents: null }],
    },
    undefined,
    1,
    "UTC",
    undefined,
    false,
    sourceLease,
  );
  const input = { leaseId: 9, expectedRevision: 4, renewalReason: "Residents staying" };

  await assert.rejects(caller.leases.finalizeDraft(input), {
    code: "BAD_REQUEST",
    message: /residents are staying/,
  });
  assert.equal((await caller.leases.finalizeDraft({ ...input, confirmResidentsStaying: true })).status, "active");
});

test("backdated renewal from ended requires the agreed start and backdated confirmations", async () => {
  const start = calendarDay(-10);
  const sourceLease = {
    id: 20,
    organizationId: 7,
    propertyId: 2,
    unitId: 3,
    status: "ended",
    archivedAt: null,
    termType: "fixed",
    startsOn: calendarDay(-40),
    endsOn: calendarDay(-20),
    continueMonthToMonthAfterEnd: false,
    securityDepositCents: 0,
  };
  const { caller } = createDatabase(
    start,
    false,
    {
      renewedFromId: 20,
      renewalDepositTreatment: null,
      tenants: [{ tenantId: 11, rentShareCents: null, depositShareCents: null }],
    },
    undefined,
    1,
    "UTC",
    undefined,
    false,
    sourceLease,
  );
  const input = { leaseId: 9, expectedRevision: 4, renewalReason: "Backdated renewal" };

  await assert.rejects(caller.leases.finalizeDraft(input), {
    code: "BAD_REQUEST",
    message: /agreed start date/,
  });
  await assert.rejects(caller.leases.finalizeDraft({ ...input, confirmAgreedStartDate: true }), {
    code: "BAD_REQUEST",
    message: /backdated charges/,
  });
  const lease = await caller.leases.finalizeDraft({
    ...input,
    confirmAgreedStartDate: true,
    confirmBackdatedCharges: true,
  });
  assert.equal(lease.status, "active");
});

test("future renewal from notice records a gap and schedules activation", async () => {
  const start = calendarDay(10);
  const sourceLease = {
    id: 20,
    organizationId: 7,
    propertyId: 2,
    unitId: 3,
    status: "notice",
    archivedAt: null,
    termType: "fixed",
    startsOn: calendarDay(-30),
    endsOn: calendarDay(5),
    continueMonthToMonthAfterEnd: false,
    securityDepositCents: 0,
  };
  const { caller, counts, activityRows, status } = createDatabase(
    start,
    false,
    {
      renewedFromId: 20,
      renewalDepositTreatment: null,
      tenants: [{ tenantId: 11, rentShareCents: null, depositShareCents: null }],
    },
    undefined,
    0,
    "UTC",
    undefined,
    false,
    sourceLease,
  );
  const input = { leaseId: 9, expectedRevision: 4, renewalReason: "Future renewal" };

  await assert.rejects(caller.leases.finalizeDraft(input), {
    code: "BAD_REQUEST",
    message: /residents are staying/,
  });
  const lease = await caller.leases.finalizeDraft({ ...input, confirmResidentsStaying: true });
  assert.equal(lease.status, "scheduled");
  assert.equal(status(), "scheduled");
  assert.deepEqual(counts(), { occupiedIncrements: 0, outboxWrites: 1 });
  const sourceFinalized = activityRows().find(
    (row) => row.action === "lease.renewal_finalized" && row.subjectId === 20,
  );
  assert.ok(sourceFinalized);
  const metadata = sourceFinalized.metadata as Record<string, unknown>;
  assert.equal(metadata.startsOn, start.toISOString().slice(0, 10));
  assert.equal(metadata.renewalId, 9);
});

test("future renewal from ended requires the agreed start date and schedules activation", async () => {
  const start = calendarDay(10);
  const sourceLease = {
    id: 20,
    organizationId: 7,
    propertyId: 2,
    unitId: 3,
    status: "ended",
    archivedAt: null,
    termType: "fixed",
    startsOn: calendarDay(-40),
    endsOn: calendarDay(5),
    continueMonthToMonthAfterEnd: false,
    securityDepositCents: 0,
  };
  const { caller, counts } = createDatabase(
    start,
    false,
    {
      renewedFromId: 20,
      renewalDepositTreatment: null,
      tenants: [{ tenantId: 11, rentShareCents: null, depositShareCents: null }],
    },
    undefined,
    0,
    "UTC",
    undefined,
    false,
    sourceLease,
  );
  const input = { leaseId: 9, expectedRevision: 4, renewalReason: "Renew after ended" };

  await assert.rejects(caller.leases.finalizeDraft(input), {
    code: "BAD_REQUEST",
    message: /agreed start date/,
  });
  const lease = await caller.leases.finalizeDraft({ ...input, confirmAgreedStartDate: true });
  assert.equal(lease.status, "scheduled");
  assert.deepEqual(counts(), { occupiedIncrements: 0, outboxWrites: 1 });
});

test("renewal finalization rejects another unfinished draft on the unit", async () => {
  const start = calendarDay(0);
  const sourceLease = {
    id: 20,
    organizationId: 7,
    propertyId: 2,
    unitId: 3,
    status: "notice",
    archivedAt: null,
    termType: "fixed",
    startsOn: calendarDay(-30),
    endsOn: calendarDay(-1),
    continueMonthToMonthAfterEnd: false,
    securityDepositCents: 0,
  };
  const { caller, counts } = createDatabase(
    start,
    false,
    {
      renewedFromId: 20,
      renewalDepositTreatment: null,
      tenants: [{ tenantId: 11, rentShareCents: null, depositShareCents: null }],
    },
    undefined,
    1,
    "UTC",
    undefined,
    false,
    sourceLease,
    true,
  );

  await assert.rejects(
    caller.leases.finalizeDraft({
      leaseId: 9,
      expectedRevision: 4,
      renewalReason: "Renewal with another draft",
      confirmResidentsStaying: true,
    }),
    { code: "CONFLICT", message: /unfinished lease/ },
  );
  assert.deepEqual(counts(), { occupiedIncrements: 0, outboxWrites: 0 });
});

test("a concurrent invoice identity conflict rereads the finalized lease", async () => {
  const { caller, counts, invoiceWrites, invoiceRows } = createDatabase(
    calendarDay(0),
    false,
    {},
    undefined,
    1,
    "UTC",
    undefined,
    true,
  );

  const finalized = await caller.leases.finalizeDraft({ leaseId: 9, expectedRevision: 4 });

  assert.equal(finalized.status, "active");
  assert.deepEqual(finalized.invoiceSummary, {
    invoiceCount: 1,
    rentTotalCents: Number(invoiceRows()[0]?.amountCents),
  });
  assert.equal(invoiceWrites(), 1);
  assert.deepEqual(counts(), { occupiedIncrements: 0, outboxWrites: 0 });
});
