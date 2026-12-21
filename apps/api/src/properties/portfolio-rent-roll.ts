import type { Prisma, PrismaClient } from "@parcelis/db";
import { getCalendarDate } from "@parcelis/jobs";
import { getInvoiceCalendarDate } from "@parcelis/schemas";
import { isOnLeaseRoster, leaseRosterPeriodSelect } from "../leases/lease-amendments";
import { loadPendingLeaseTerms, loadProtectedFinalPeriodBilling } from "../leases/lease-activity";

type RentPeriod = { sourceKey: string | null; periodStartsOn: Date; periodEndsOn: Date };

function coversRentPeriod(invoices: RentPeriod[], sourceKey: string, start: string, end: string) {
  const first = invoices.find((invoice) => invoice.sourceKey === sourceKey);
  if (!first || getInvoiceCalendarDate(first.periodStartsOn) !== start) return false;

  const firstEnd = getInvoiceCalendarDate(first.periodEndsOn);
  // An early lease end can retain the original charge for the final month.
  if (firstEnd >= end) return true;
  if (firstEnd < start) return false;

  const next = new Date(firstEnd);
  next.setUTCDate(next.getUTCDate() + 1);
  const continuationKey = sourceKey.replace(/^(rent:[^:]+:)/, "$1continuation:");
  return invoices.some(
    (invoice) =>
      invoice.sourceKey === continuationKey &&
      getInvoiceCalendarDate(invoice.periodStartsOn) === getInvoiceCalendarDate(next) &&
      getInvoiceCalendarDate(invoice.periodEndsOn) >= end,
  );
}

// Retrieves the rent roll for a portfolio of properties within an organization for the current month.
export async function getPortfolioRentRoll(
  prisma: PrismaClient,
  organization: { id: number; timeZone: string; currencyCode: string },
  canViewUnits: boolean,
  now = new Date(),
) {
  // Determine the current month and the start and end dates for the rent roll calculation.
  const month = getCalendarDate(now, organization.timeZone).slice(0, 7);
  const start = new Date(`${month}-01`);
  const next = new Date(start);
  next.setUTCMonth(next.getUTCMonth() + 1);
  const property = { status: { not: "archived" } } satisfies Prisma.PropertyWhereInput;
  const [invoices, coveredLeases] = await Promise.all([
    prisma.invoice.findMany({
      where: {
        organizationId: organization.id,
        property,
        sourceKey: { startsWith: "rent:" },
        isSecurityDeposit: false,
        status: { not: "void" },
        periodStartsOn: { gte: start, lt: next },
      },
      select: {
        leaseId: true,
        sourceKey: true,
        periodStartsOn: true,
        periodEndsOn: true,
        currencyCode: true,
        amountCents: true,
        balanceCents: true,
        lease: { select: { unitId: true } },
        payments: { where: { reversedAt: null, amountCents: { gt: 0 } }, select: { id: true }, take: 1 },
      },
    }),
    prisma.lease.findMany({
      where: {
        organizationId: organization.id,
        property,
        archivedAt: null,

        monthlyRentCents: { gt: 0 },
        startsOn: { lt: next },
        OR: [
          {
            status: { in: ["active", "notice", "scheduled"] },
            OR: [{ endsOn: null }, { endsOn: { gte: start } }, { continueMonthToMonthAfterEnd: true }],
          },
          { status: "ended", endsOn: { gte: start } },
        ],
      },
      select: {
        id: true,
        startsOn: true,
        endsOn: true,
        amendmentEffectiveOn: true,
        billingResponsibility: true,
        continueMonthToMonthAfterEnd: true,
        tenants: { select: { tenantId: true, ...leaseRosterPeriodSelect } },
      },
    }),
  ]);
  const monthStart = getInvoiceCalendarDate(start);
  const monthEnd = getInvoiceCalendarDate(new Date(next.getTime() - 86_400_000));
  const [pendingTerms, finalPeriodBilling] = await Promise.all([
    loadPendingLeaseTerms(prisma, organization.id, new Date(monthEnd), coveredLeases),
    loadProtectedFinalPeriodBilling(
      prisma,
      organization.id,
      month,
      coveredLeases
        .filter(
          (lease) =>
            lease.amendmentEffectiveOn && lease.endsOn && getInvoiceCalendarDate(lease.endsOn).slice(0, 7) === month,
        )
        .map(({ id }) => id),
    ),
  ]);
  const invoicesByLease = new Map<number, RentPeriod[]>();
  for (const invoice of invoices) {
    const schedule = invoicesByLease.get(invoice.leaseId) ?? [];
    schedule.push(invoice);
    invoicesByLease.set(invoice.leaseId, schedule);
  }
  // A generation cursor can outlive a deleted invoice. Verify this month's saved charges directly.
  const incomplete = coveredLeases.some((lease) => {
    if (!lease.startsOn) return true;
    const leaseStart = getInvoiceCalendarDate(lease.startsOn);
    const periodStart = leaseStart > monthStart ? leaseStart : monthStart;
    const pending = pendingTerms.get(lease.id);
    const leaseEnd = pending ? pending.endsOn : lease.endsOn && getInvoiceCalendarDate(lease.endsOn);
    const periodEnd = leaseEnd && leaseEnd < monthEnd && !lease.continueMonthToMonthAfterEnd ? leaseEnd : monthEnd;
    if (periodEnd < periodStart) return false;

    const finalBilling = finalPeriodBilling.get(lease.id);
    if (finalBilling === null) return true;
    const identity =
      finalBilling?.billingResponsibility ?? pending?.billingResponsibility ?? lease.billingResponsibility;
    const schedule = invoicesByLease.get(lease.id) ?? [];
    if (identity === "joint") return !coversRentPeriod(schedule, `rent:${month}:joint`, periodStart, periodEnd);
    if (identity !== "individual") return true;

    const tenantIds =
      finalBilling?.tenantIds ??
      pending?.tenantIds ??
      lease.tenants.filter((tenant) => isOnLeaseRoster(tenant, new Date(periodStart))).map(({ tenantId }) => tenantId);
    return (
      tenantIds.length === 0 ||
      tenantIds.some(
        (tenantId) => !coversRentPeriod(schedule, `rent:${month}:tenant:${tenantId}`, periodStart, periodEnd),
      )
    );
  });
  const totals = new Map<string, { currency: string; cents: number; collectedCents: number }>();
  const scheduledUnits = new Set<number>();
  const paidUnits = new Set<number>();
  let hasUnassignedRent = false;
  for (const invoice of invoices) {
    const total = totals.get(invoice.currencyCode) ?? { currency: invoice.currencyCode, cents: 0, collectedCents: 0 };
    total.cents += invoice.amountCents;
    total.collectedCents += Math.max(0, invoice.amountCents - Math.max(0, invoice.balanceCents));
    totals.set(invoice.currencyCode, total);
    if (invoice.amountCents <= 0) continue;
    if (invoice.lease.unitId === null) {
      hasUnassignedRent = true;
    } else {
      scheduledUnits.add(invoice.lease.unitId);
      if (invoice.payments.length) paidUnits.add(invoice.lease.unitId);
    }
  }
  return {
    month,
    incomplete,
    totals: totals.size
      ? Array.from(totals.values())
      : [{ currency: organization.currencyCode, cents: 0, collectedCents: 0 }],
    units: canViewUnits ? { scheduled: scheduledUnits.size, paid: paidUnits.size, hasUnassignedRent } : null,
  };
}
