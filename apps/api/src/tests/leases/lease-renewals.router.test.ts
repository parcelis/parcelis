import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "@parcelis/db";
import { leaseRenewInputSchema } from "@parcelis/schemas";
import { appRouter } from "../../router/app.router";
import type { Context } from "../../router/context";
import { withLeaseSelectionQueries } from "./lease-selection-fixture";

function createCaller(prisma: unknown) {
  return appRouter.createCaller({
    prisma,
    session: { user: { id: 1, role: "administrator" } },
    organization: { organizationId: 7, organization: { timeZone: "UTC", allowPartialPayments: true } },
  } as unknown as Context);
}

const sourceLease = {
  id: 10,
  organizationId: 7,
  renewedFromId: null,
  leaseDraftKey: "source-key",
  currencyCode: "USD",
  propertyId: 2,
  unitId: 3,
  monthlyRentCents: 150_000,
  rentChargeId: 4,
  securityDepositCents: 25_000,
  depositTerms: [],
  billingResponsibility: "individual",
  allowPartialPayments: true,
  rentDueDay: 1,
  continueMonthToMonthAfterEnd: false,
  termType: "fixed",
  startsOn: new Date("2099-01-01"),
  endsOn: new Date("2099-06-30"),
  status: "notice",
  draftStep: "review",
  revision: 2,
  amendmentEffectiveOn: null,
  archivedAt: null,
};

const renewRequest = leaseRenewInputSchema.parse({
  id: 10,
  expectedRevision: 2,
  startsOn: "2099-07-01",
  reason: "Residents staying another term",
});

function selected<T extends Record<string, unknown>>(row: T | undefined, select?: Record<string, boolean>) {
  if (!row) return null;
  return Object.fromEntries(Object.entries(row).filter(([key]) => !select || select[key]));
}

test("two concurrent renew calls create one linked draft and preserve source terms", async () => {
  const leases: Array<Record<string, unknown>> = [{ ...sourceLease }];
  const events: Array<Record<string, unknown>> = [];
  let createAttempts = 0;
  let createData: Record<string, unknown> | null = null;
  let firstFinished = false;
  let resolveFirst!: () => void;
  const firstCommitted = new Promise<void>((resolve) => {
    resolveFirst = resolve;
  });
  const finishFirst = () => {
    if (firstFinished) return;
    firstFinished = true;
    resolveFirst();
  };

  const findLease = async (where: Record<string, unknown>, select?: Record<string, boolean>) => {
    if (where.renewedFromId === 10) {
      return selected(
        leases.find((lease) => lease.renewedFromId === 10),
        select,
      );
    }
    if (where.id === 10) return selected(leases[0], select);
    return null;
  };
  const findEvent = async (where: Record<string, unknown>) => {
    const metadataEquals = (where.metadata as { equals?: unknown } | undefined)?.equals;
    return (
      events.find(
        (event) =>
          event.organizationId === where.organizationId &&
          event.subjectType === where.subjectType &&
          event.subjectId === where.subjectId &&
          (!where.action || event.action === where.action) &&
          (!where.metadata || (event.metadata as Record<string, unknown> | undefined)?.renewalId === metadataEquals),
      ) ?? null
    );
  };

  const baseTx = () => ({
    property: { findFirstOrThrow: async () => ({ id: 2, status: "active", occupiedUnits: 1 }) },
    unit: { findFirstOrThrow: async () => ({ id: 3, archivedAt: null }) },
    tenant: { findMany: async () => [{ id: 5, archivedAt: null }] },
    lease: {
      findFirst: async ({ where, select }: { where: Record<string, unknown>; select?: Record<string, boolean> }) =>
        findLease(where, select),
      findMany: async () => [],
      update: async ({ data }: { data: { revision?: { increment?: number } } }) => {
        leases[0]!.revision = Number(leases[0]!.revision) + (data.revision?.increment ?? 0);
        return leases[0];
      },
      create: async ({ data, select }: { data: Record<string, unknown>; select?: Record<string, boolean> }) => {
        createAttempts += 1;
        if (createAttempts > 1) {
          await firstCommitted;
          throw new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
            code: "P2002",
            clientVersion: "7.10.0",
          });
        }
        createData = data;
        const renewal = {
          id: 101,
          organizationId: 7,
          leaseDraftKey: "renewal-draft-key",
          status: "draft",
          archivedAt: null,
          renewedFromId: 10,
          startsOn: data.startsOn,
          revision: 0,
        };
        leases.push(renewal);
        return selected(renewal, select);
      },
    },
    leaseTenant: {
      findMany: async () => [{ tenantId: 5, rentShareCents: 150_000, depositShareCents: 25_000 }],
    },
    invoice: {
      findMany: async () => [{ id: 70 }],
    },
    activityEvent: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        events.push(data);
        return { id: events.length };
      },
      findFirst: async ({ where }: { where: Record<string, unknown> }) => findEvent(where),
    },
  });

  const prisma = {
    $transaction: async (callback: (client: Record<string, unknown>) => Promise<unknown>) => {
      try {
        return await callback(withLeaseSelectionQueries(baseTx()));
      } finally {
        finishFirst();
      }
    },
  };
  const caller = createCaller(prisma);
  const results = await Promise.all([
    caller.leaseOperations.renew(renewRequest),
    caller.leaseOperations.renew(renewRequest),
  ]);

  assert.deepEqual(results, [
    { id: 101, leaseDraftKey: "renewal-draft-key", status: "draft", archivedAt: null },
    { id: 101, leaseDraftKey: "renewal-draft-key", status: "draft", archivedAt: null },
  ]);
  assert.equal(leases.filter((lease) => lease.renewedFromId === 10).length, 1);
  assert.equal(events.filter((event) => event.action === "lease.renewal_started").length, 1);
  assert.equal(leases[0]!.revision, 3);
  assert.deepEqual(createData, {
    organizationId: 7,
    renewedFromId: 10,
    propertyId: 2,
    unitId: 3,
    monthlyRentCents: 150_000,
    currencyCode: "USD",
    rentChargeId: 4,
    billingResponsibility: "individual",
    allowPartialPayments: true,
    rentDueDay: 1,
    termType: "fixed",
    startsOn: new Date("2099-07-01"),
    draftStep: "terms",
    securityDepositCents: 25_000,
    renewalDepositTreatment: "carry_over",
    tenants: { create: [{ tenantId: 5, rentShareCents: 150_000, depositShareCents: 25_000 }] },
  });
});

test("renewal retries re-read the linked draft after repeated transaction conflicts", async () => {
  const linked = {
    id: 101,
    leaseDraftKey: "renewal-draft-key",
    status: "draft",
    archivedAt: null,
    startsOn: new Date("2099-07-01"),
    renewedFromId: 10,
    organizationId: 7,
  };
  const events = [
    {
      organizationId: 7,
      subjectType: "lease",
      subjectId: 10,
      action: "lease.renewal_started",
      metadata: {
        renewalId: 101,
        startsOn: "2099-07-01",
        reason: renewRequest.reason,
        expectedRevision: 2,
      },
    },
  ];
  let transactionCalls = 0;
  const prisma = {
    $transaction: async () => {
      transactionCalls += 1;
      throw new Prisma.PrismaClientKnownRequestError("Transaction conflict", {
        code: "P2034",
        clientVersion: "7.10.0",
      });
    },
    lease: {
      findFirst: async ({ where, select }: { where: Record<string, unknown>; select?: Record<string, boolean> }) => {
        if (where.renewedFromId === 10) return selected({ ...linked }, select);
        if (where.id === 10) return selected({ id: 10, revision: 3 }, select);
        return null;
      },
    },
    activityEvent: {
      findFirst: async () => events[0] ?? null,
    },
  };
  const caller = createCaller(prisma);

  assert.deepEqual(await caller.leaseOperations.renew(renewRequest), {
    id: 101,
    leaseDraftKey: "renewal-draft-key",
    status: "draft",
    archivedAt: null,
  });
  assert.equal(transactionCalls, 3);

  await assert.rejects(caller.leaseOperations.renew({ ...renewRequest, reason: "A different reason" }), {
    code: "CONFLICT",
    message: /already exists/,
  });
  assert.equal(transactionCalls, 6);
});
