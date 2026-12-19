import type { Prisma } from "@parcelis/db";
import { hasInvoicePaymentHistory } from "@parcelis/schemas";

// Determines if a rent invoice is protected from being voided due to its status, payment history, or notes.
export function isProtectedRentInvoice(
  invoice: Pick<
    Prisma.InvoiceGetPayload<true>,
    "status" | "issuedAt" | "dueOn" | "amountCents" | "balanceCents" | "paidOn" | "paidByTenantId" | "paymentMethod"
  > & { _count: { payments: number; notes: number } },
  today: string,
) {
  const zeroCharge = invoice.status === "paid" && invoice.amountCents === 0;
  return (
    Boolean(invoice.issuedAt) ||
    (invoice.status !== "open" && !zeroCharge) ||
    invoice.balanceCents !== invoice.amountCents ||
    hasInvoicePaymentHistory(invoice, invoice._count.payments) ||
    invoice._count.notes > 0 ||
    invoice.dueOn.toISOString().slice(0, 10) <= today
  );
}

export function findManuallyEditedInvoice(tx: Prisma.TransactionClient, organizationId: number, invoiceIds: number[]) {
  return tx.activityEvent.findFirst({
    where: { organizationId, subjectType: "invoice", subjectId: { in: invoiceIds }, action: "invoice.updated" },
    select: { subjectId: true },
  });
}
