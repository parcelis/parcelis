import { Prisma } from "@parcelis/db";

import { getCalendarDate } from "@parcelis/jobs";

import {
  getReceivableStatus,
  planLeaseDeposits,
  planLeaseRentCharges,
  type LeaseRentPlanInput,
} from "@parcelis/schemas";

import { TRPCError } from "@trpc/server";

import { recordInvoiceActivity } from "../modules/activity-events";

import { createLeaseDepositInvoices, createLeaseRentInvoices, getLeaseRentInvoiceSummary } from "@parcelis/db";

import { markInvoiceReceiptReconciliation } from "./partial-payments";

export function getMonthlyDueDate(periodStartsOn: Date, rentDueDay: number) {
  const lastDayOfMonth = new Date(periodStartsOn.getFullYear(), periodStartsOn.getMonth() + 1, 0).getDate();
  return new Date(periodStartsOn.getFullYear(), periodStartsOn.getMonth(), Math.min(rentDueDay, lastDayOfMonth));
}

export function isFutureLeaseStart(startsOn: Date, timeZone: string) {
  return startsOn.toISOString().slice(0, 10) > getCalendarDate(new Date(), timeZone);
}

export function planCompleteLeaseRentCharges(
  input: Omit<LeaseRentPlanInput, "startsOn" | "endsOn"> & { startsOn: Date; endsOn: Date | null },
) {
  try {
    return planLeaseRentCharges({
      ...input,
      startsOn: input.startsOn.toISOString().slice(0, 10),
      endsOn: input.endsOn?.toISOString().slice(0, 10) ?? null,
    });
  } catch (error) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: error instanceof Error ? error.message : "Invalid lease rent schedule.",
    });
  }
}

export function getGeneratedRentThrough(charges: ReturnType<typeof planLeaseRentCharges> | null | undefined) {
  const lastCharge = charges?.at(-1);
  return lastCharge ? new Date(`${lastCharge.periodEndsOn}T00:00:00.000Z`) : null;
}

export async function writeLeaseRentSchedule(
  tx: Prisma.TransactionClient,
  input: {
    organizationId: number;
    leaseId: number;
    propertyId: number;
    currencyCode: string;
    rentChargeId?: number | null;
    today: string;
    charges: ReturnType<typeof planLeaseRentCharges>;
  },
) {
  const charge = input.rentChargeId
    ? await tx.invoiceCharge.findFirst({ where: { id: input.rentChargeId, organizationId: input.organizationId } })
    : await tx.invoiceCharge.findFirst({ where: { organizationId: input.organizationId, isDefault: true } });
  if (!charge) throw new TRPCError({ code: "BAD_REQUEST", message: "Select a rent charge." });
  const invoices = await createLeaseRentInvoices(tx, {
    ...input,
    item: charge.name,
    description: charge.description,
    billingRevision: 1,
  });
  for (const invoice of invoices) await recordInvoiceActivity(tx, invoice, "invoice.created");
  return getLeaseRentInvoiceSummary(tx, input.organizationId, input.leaseId, 1);
}

export async function writeLeaseDepositSchedule(
  tx: Prisma.TransactionClient,
  input: Parameters<typeof createLeaseDepositInvoices>[1] & { charges: ReturnType<typeof planLeaseDeposits> },
  actor: { id: string | number; name: string },
) {
  if (!input.charges.length) return;
  const invoices = await createLeaseDepositInvoices(tx, input);
  const partiallyPaidInvoiceIds: number[] = [];
  for (const [index, invoice] of invoices.entries()) {
    await recordInvoiceActivity(tx, invoice, "invoice.created", undefined, actor);
    const payment = input.charges[index]?.payment;
    if (!payment) continue;

    const { paidByTenantId: tenantId, amountCents, paidOn: paymentDate, paymentMethod } = payment;
    const paidOn = new Date(paymentDate);
    const balanceCents = invoice.amountCents - amountCents;
    if (balanceCents > 0) partiallyPaidInvoiceIds.push(invoice.id);
    await tx.invoicePayment.create({
      data: {
        organizationId: input.organizationId,
        invoiceId: invoice.id,
        tenantId,
        amountCents,
        paidOn,
        paymentMethod,
      },
    });
    await tx.invoice.update({
      where: { id: invoice.id },
      data: {
        balanceCents,
        status: getReceivableStatus({ dueOn: invoice.dueOn, balanceCents, status: "open" }, input.today),
        ...(balanceCents === 0 ? { paidOn, paidByTenantId: tenantId, paymentMethod } : {}),
      },
    });
    await recordInvoiceActivity(
      tx,
      invoice,
      "invoice.payment_recorded",
      { tenantId, amountCents, paidOn: paidOn.toISOString(), paymentMethod, reconcileReceipt: true },
      actor,
    );
  }
  if (partiallyPaidInvoiceIds.length) {
    await markInvoiceReceiptReconciliation(tx, input.organizationId, ...partiallyPaidInvoiceIds);
  }
}
