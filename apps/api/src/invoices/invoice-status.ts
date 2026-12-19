import { Prisma, type PrismaClient } from "@parcelis/db";

import { getCalendarDate } from "@parcelis/jobs";

import { getReceivableStatus } from "@parcelis/schemas";

export function getInvoiceStatus(dueOn: Date, balanceCents: number, timeZone: string) {
  return getReceivableStatus({ dueOn, balanceCents, status: "open" }, getCalendarDate(new Date(), timeZone));
}

export async function synchronizeOverdueInvoices(
  prisma: PrismaClient | Prisma.TransactionClient,
  organizationId: number,
  billingDate: string,
) {
  const today = new Date(`${billingDate}T00:00:00.000Z`);
  await Promise.all([
    prisma.invoice.updateMany({
      where: { organizationId, status: { in: ["open", "overdue"] }, balanceCents: 0 },
      data: { status: "paid" },
    }),
    prisma.invoice.updateMany({
      where: { organizationId, status: "open", balanceCents: { gt: 0 }, dueOn: { lt: today } },
      data: { status: "overdue" },
    }),
    prisma.invoice.updateMany({
      where: { organizationId, status: "overdue", balanceCents: { gt: 0 }, dueOn: { gte: today } },
      data: { status: "open" },
    }),
  ]);
}
