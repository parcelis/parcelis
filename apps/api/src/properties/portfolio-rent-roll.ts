import type { Prisma, PrismaClient } from "@parcelis/db";
import { getCalendarDate } from "@parcelis/jobs";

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
        currencyCode: true,
        amountCents: true,
        balanceCents: true,
        _count: { select: { items: true } },
        lease: { select: { unitId: true } },
        payments: { where: { reversedAt: null, amountCents: { gt: 0 } }, select: { id: true }, take: 1 },
      },
    }),
    prisma.lease.findMany({
      where: {
        organizationId: organization.id,
        property,
        archivedAt: null,
        status: { in: ["active", "notice", "scheduled"] },
        monthlyRentCents: { gt: 0 },
        startsOn: { lt: next },
        OR: [{ endsOn: null }, { endsOn: { gte: start } }, { continueMonthToMonthAfterEnd: true }],
      },
      select: { endsOn: true, rentGeneratedThrough: true, continueMonthToMonthAfterEnd: true },
    }),
  ]);
  const monthEnd = new Date(next.getTime() - 86_400_000);
  const incomplete =
    invoices.some((invoice) => invoice._count.items !== 1) ||
    coveredLeases.some((lease) => {
      const through =
        lease.endsOn && lease.endsOn < monthEnd && !lease.continueMonthToMonthAfterEnd ? lease.endsOn : monthEnd;
      return !lease.rentGeneratedThrough || lease.rentGeneratedThrough < through;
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
