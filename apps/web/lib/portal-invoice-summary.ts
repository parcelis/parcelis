import { getBillingCalendarDate, getInvoiceCalendarDate } from "@parcelis/schemas";

type PortalInvoice = {
  amountCents: number;
  balanceCents: number;
  dueOn: Date | string;
  status: string;
  timeZone?: string;
};

export function summarizePortalInvoices(invoices: readonly PortalInvoice[], now = new Date()) {
  return invoices.reduce(
    (totals, invoice) => {
      if (invoice.status === "void") return totals;
      totals.invoicedCents += invoice.amountCents;
      const balance = Math.max(invoice.balanceCents, 0);
      const today = getBillingCalendarDate(invoice.timeZone ?? "UTC", now);
      const dueDate = getInvoiceCalendarDate(invoice.dueOn);
      const nextMonth = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 1))
        .toISOString()
        .slice(0, 7);
      if (dueDate < today) totals.overdueCents += balance;
      if (dueDate <= today) totals.dueCents += balance;
      if (dueDate.slice(0, 7) === nextMonth) totals.nextMonthCents += balance;
      return totals;
    },
    { invoicedCents: 0, overdueCents: 0, dueCents: 0, nextMonthCents: 0 },
  );
}
