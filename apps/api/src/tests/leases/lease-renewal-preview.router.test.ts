import assert from "node:assert/strict";
import test from "node:test";
import { appRouter } from "../../router/app.router";
import type { Context } from "../../router/context";
import { withLeaseSelectionQueries } from "./lease-selection-fixture";

function createCaller(prisma: unknown, role = "administrator", rentScheduleMonths = 12) {
  return appRouter.createCaller({
    prisma,
    session: { user: { id: 1, role } },
    organization: {
      organizationId: 7,
      organization: { timeZone: "UTC", allowPartialPayments: true, currencyCode: "USD", rentScheduleMonths },
    },
  } as unknown as Context);
}

function calendarDay(offset: number) {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + offset));
}

function createDatabase(options: {
  revision?: number;
  renewedFromId?: number | null;
  sourceStatus?: string;
  conflictingInvoice?: { id: number; invoiceNumber: number; leaseId: number };
  role?: string;
  rentScheduleMonths?: number;
  draft?: Record<string, unknown>;
}) {
  const startsOn = calendarDay(10);
  const endsOn = new Date(Date.UTC(startsOn.getUTCFullYear(), startsOn.getUTCMonth() + 2, 0));
  const draft = {
    id: 9,
    organizationId: 7,
    renewedFromId: options.renewedFromId === undefined ? 20 : options.renewedFromId,
    status: "draft",
    archivedAt: null,
    revision: options.revision ?? 4,
    propertyId: 2,
    unitId: 3,
    termType: "fixed",
    startsOn,
    endsOn,
    monthlyRentCents: 10_000,
    securityDepositCents: 25_000,
    rentChargeId: null,
    rentDueDay: 1,
    continueMonthToMonthAfterEnd: false,
    billingResponsibility: "joint",
    allowPartialPayments: true,
    renewalDepositTreatment: "carry_over",
    depositTerms: [],
    tenants: [{ tenantId: 11, rentShareCents: null, depositShareCents: null }],
    ...options.draft,
  };
  const source = {
    id: 20,
    status: options.sourceStatus ?? "notice",
    termType: "fixed",
    startsOn: calendarDay(-30),
    endsOn: calendarDay(-1),
    archivedAt: null,
    continueMonthToMonthAfterEnd: false,
    propertyId: 2,
    unitId: 3,
    currencyCode: "USD",
    securityDepositCents: 25_000,
    property: { id: 2, name: "Example" },
    unit: { id: 3, name: "1A" },
    organization: { currencyCode: "USD" },
  };
  const tx = {
    lease: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        if (where.id === 9) return draft;
        if (where.id === 20) return source;
        if (where.status === "draft" && where.id && typeof where.id === "object") return null;
        return null;
      },
      findMany: async () => [],
    },
    activityEvent: {
      findFirst: async () => ({
        metadata: { renewalId: 9, startsOn: "2099-07-01", reason: "Residents staying", expectedRevision: 4 },
      }),
    },
    invoice: {
      findMany: async ({ where }: { where: Record<string, unknown> }) => {
        if (where.leaseId === 20) {
          return [
            {
              id: 70,
              invoiceNumber: 70,
              isSecurityDeposit: true,
              amountCents: 25_000,
              balanceCents: 0,
              dueOn: calendarDay(-40),
              status: "paid",
              currencyCode: "USD",
            },
          ];
        }
        if (options.conflictingInvoice) return [options.conflictingInvoice];
        return [];
      },
    },
  };
  const prisma = {
    $transaction: async (callback: (client: typeof tx) => Promise<unknown>) => callback(withLeaseSelectionQueries(tx)),
    rolePermission: {
      findUnique: async () => ({ role: "lease_manager", resource: "leases", canView: true }),
      findMany: async () => [{ resource: "leases", canView: true }],
    },
  };
  return { caller: createCaller(prisma, options.role, options.rentScheduleMonths), startsOn, endsOn };
}

test("renewal preview returns planned rent invoices, source invoices, and deposit treatment", async () => {
  const { caller, startsOn } = createDatabase({});
  const preview = await caller.leases.renewalPreview({ leaseId: 9, expectedRevision: 4 });

  assert.equal(preview.startsOn, startsOn.toISOString().slice(0, 10));
  assert.ok(preview.periodCount > 0);
  assert.equal(preview.plannedRentInvoices.length, preview.periodCount);
  assert.equal(
    preview.rentTotalCents,
    preview.plannedRentInvoices.reduce((total, invoice) => total + invoice.amountCents, 0),
  );
  assert.deepEqual(preview.conflicts, []);
  assert.deepEqual(preview.deposit, {
    treatment: "carry_over",
    carriedDepositCents: 25_000,
    newDepositCents: 0,
    newDepositCount: 0,
  });
  assert.equal(preview.sourceInvoices?.length, 1);
  assert.equal(preview.permissions.invoicesView, true);
  assert.equal(preview.requiredConfirmations.residentsStaying, true);
  assert.equal(preview.requiredConfirmations.agreedStartDate, false);
  assert.equal(preview.requiredConfirmations.newDepositCharge, false);
});

test("renewal preview reports billing conflicts and redacts invoice details without permission", async () => {
  const { caller } = createDatabase({
    sourceStatus: "ended",
    conflictingInvoice: { id: 77, invoiceNumber: 55, leaseId: 31 },
    role: "lease_manager",
  });
  const preview = await caller.leases.renewalPreview({ leaseId: 9, expectedRevision: 4 });

  assert.equal(preview.permissions.invoicesView, false);
  assert.equal(preview.sourceInvoices, null);
  assert.deepEqual(
    preview.conflicts.map(({ code, leaseId, invoiceId, invoiceNumber }) => ({
      code,
      leaseId,
      invoiceId,
      invoiceNumber,
    })),
    [{ code: "billing", leaseId: 31, invoiceId: 77, invoiceNumber: null }],
  );
  assert.equal(preview.requiredConfirmations.agreedStartDate, true);
});

test("renewal preview uses the organization rent schedule horizon", async () => {
  for (const months of [1, 24]) {
    const { caller } = createDatabase({
      rentScheduleMonths: months,
      draft: { termType: "month_to_month", endsOn: null },
    });
    const preview = await caller.leases.renewalPreview({ leaseId: 9, expectedRevision: 4 });
    assert.equal(preview.periodCount, months);
  }
});

test("renewal preview rejects stale revisions and non-renewal drafts", async () => {
  const stale = createDatabase({ revision: 5 });
  await assert.rejects(stale.caller.leases.renewalPreview({ leaseId: 9, expectedRevision: 4 }), {
    code: "CONFLICT",
  });

  const standalone = createDatabase({ renewedFromId: null });
  await assert.rejects(standalone.caller.leases.renewalPreview({ leaseId: 9, expectedRevision: 4 }), {
    code: "BAD_REQUEST",
    message: /not a renewal/,
  });
});
