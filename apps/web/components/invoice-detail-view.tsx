"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Building2,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  FileText,
  Info,
  RotateCcw,
  UserRound,
} from "lucide-react";
import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Card,
  CardContent,
  Label,
  Textarea,
} from "@parcelis/ui";
import { apiClient, queryKeys } from "./api-client";
import { formatInvoiceNumber, formatPaymentMethod } from "@parcelis/schemas";
import { InvoiceActions } from "./invoice-actions";
import { LoadingState } from "./loading-state";
import { NavigationRail } from "./navigation-rail";
import { formatDate } from "../lib/date";
import { getInvoiceLink, getPropertyLink } from "../lib/entity-links";
import { formatCurrency } from "../lib/format";

function invoiceStatusClass(status: string) {
  if (status === "paid") return "bg-parcelis-green text-parcelis-charcoal";
  if (status === "overdue") return "bg-red-100 text-red-700";
  if (status === "void") return "bg-parcelis-porcelain text-parcelis-gray";
  return "bg-parcelis-green/20 text-parcelis-charcoal";
}

function getInvoiceStamp(invoice: { amountCents: number; balanceCents: number; status: string }) {
  if (invoice.status === "void") return { label: "Canceled", className: "border-slate-400 text-slate-400" };
  if (invoice.status === "paid" || invoice.balanceCents === 0) {
    return { label: "Paid", className: "border-parcelis-green text-parcelis-green" };
  }
  if (invoice.balanceCents < invoice.amountCents) {
    return { label: "Partially Paid", className: "border-amber-500 text-amber-500" };
  }
  if (invoice.status === "overdue") return { label: "Overdue", className: "border-red-600 text-red-600" };
  return null;
}

function formatDateTime(value: Date | string) {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}

function formatActivityAction(action: string) {
  const labels: Record<string, string> = {
    "invoice.created": "Invoice created",
    "invoice.updated": "Invoice updated",
    "invoice.note_added": "Invoice note added",
    "invoice.note_updated": "Invoice note updated",
    "invoice.note_deleted": "Invoice note deleted",
    "invoice.payment_recorded": "Payment recorded",
    "invoice.payment_deleted": "Payment deleted",
    "invoice.payment_reversed": "Payment reversed",
    "invoice.payment_refunded": "Payment partially refunded",
  };
  return labels[action] ?? action;
}

type InvoiceActivityEvent = {
  id: number;
  action: string;
  subjectReference: string | null;
  actorLabel: string | null;
  metadata: unknown;
  createdAt: Date | string;
};

function getActivityMessage(event: InvoiceActivityEvent, currency: string) {
  if (
    ["invoice.note_added", "invoice.note_updated", "invoice.note_deleted"].includes(event.action) &&
    event.metadata &&
    typeof event.metadata === "object" &&
    "noteId" in event.metadata &&
    typeof event.metadata.noteId === "number"
  ) {
    return `Note #${event.metadata.noteId}${event.actorLabel ? ` · ${event.actorLabel}` : ""}`;
  }
  if (event.action !== "invoice.payment_recorded" || !event.metadata || typeof event.metadata !== "object") return null;
  const metadata = event.metadata as { amountCents?: number; paidOn?: string; paymentMethod?: string };
  if (typeof metadata.amountCents !== "number" || !metadata.paidOn || !metadata.paymentMethod) return null;
  return `Payment of ${formatCurrency(metadata.amountCents, currency)} received on ${formatDate(metadata.paidOn)} through ${formatPaymentMethod(metadata.paymentMethod)}${event.actorLabel ? `. Recorded by ${event.actorLabel}` : ""}.`;
}

function ReversePaymentButton({ invoiceId, paymentId }: { invoiceId: number; paymentId: number }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [isMounted, setIsMounted] = useState(false);
  const queryClient = useQueryClient();
  useEffect(() => setIsMounted(true), []);
  const reversePayment = useMutation({
    mutationFn: () => apiClient.invoices.reversePayment.mutate({ id: paymentId, reason }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["invoices"] });
      void queryClient.invalidateQueries({ queryKey: ["properties", "list"] });
      void queryClient.invalidateQueries({ queryKey: ["activityEvents"] });
      void queryClient.invalidateQueries({ queryKey: queryKeys.notes.list({ invoiceId }) });
      setReason("");
      setOpen(false);
    },
  });
  const { isPending, reset } = reversePayment;
  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (isPending) return;
      if (!nextOpen) {
        reset();
        setReason("");
      }
      setOpen(nextOpen);
    },
    [isPending, reset],
  );

  return (
    <>
      <Button
        aria-label="Reverse payment"
        className="h-8 w-8 px-0"
        size="sm"
        type="button"
        variant="ghost"
        onClick={() => setOpen(true)}
      >
        <RotateCcw className="h-4 w-4" />
      </Button>
      {isMounted
        ? createPortal(
            <AlertDialog onOpenChange={handleOpenChange} open={open}>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Reverse payment?</AlertDialogTitle>
                  <AlertDialogDescription>
                    The payment will remain in the history and its amount will be restored to the invoice balance.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <div className="mt-4 flex flex-col gap-3">
                  <Label htmlFor={`reversal-reason-${paymentId}`}>Reason</Label>
                  <Textarea
                    disabled={reversePayment.isPending}
                    id={`reversal-reason-${paymentId}`}
                    maxLength={500}
                    value={reason}
                    onChange={(event) => {
                      if (reversePayment.isPending) return;
                      reversePayment.reset();
                      setReason(event.target.value);
                    }}
                  />
                  <Alert className="bg-parcelis-porcelain text-parcelis-gray dark:bg-parcelis-slate" role="note">
                    <Info aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                    <AlertDescription>This changes the records; it does not send money back.</AlertDescription>
                  </Alert>
                </div>
                {reversePayment.error ? <p className="text-sm text-red-700">{reversePayment.error.message}</p> : null}
                <AlertDialogFooter>
                  <Button
                    disabled={reversePayment.isPending}
                    type="button"
                    variant="secondary"
                    onClick={() => handleOpenChange(false)}
                  >
                    Cancel
                  </Button>
                  <Button
                    disabled={reversePayment.isPending || !reason.trim()}
                    type="button"
                    onClick={() => reversePayment.mutate()}
                  >
                    Reverse payment
                  </Button>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>,
            document.body,
          )
        : null}
    </>
  );
}

type InvoiceDetailViewProps = {
  embedded?: boolean;
  invoiceId?: number;
};

export function InvoiceDetailView({ embedded = false, invoiceId: providedInvoiceId }: InvoiceDetailViewProps) {
  const params = useParams<{ invoiceId: string }>();
  const invoiceId = providedInvoiceId ?? Number(params.invoiceId);
  const isEmbedded = embedded;
  const queryClient = useQueryClient();
  const invoiceQuery = useQuery({
    queryKey: ["invoices", "byId", invoiceId],
    queryFn: () => apiClient.invoices.byId.query({ id: invoiceId }),
  });
  const invoicesQuery = useQuery({
    queryKey: ["invoices", "list"],
    queryFn: () => apiClient.invoices.list.query({}),
    enabled: !isEmbedded,
  });
  const invoice = invoiceQuery.data;
  const payPalActivity = useQuery({
    queryKey: ["invoices", "paypal", invoiceId],
    queryFn: () => apiClient.paypal.paymentActivity.query({ invoiceId }),
    enabled: Boolean(invoice),
    refetchInterval: (query) =>
      query.state.data?.enabled ||
      query.state.data?.pending ||
      query.state.data?.managedPayments.some((payment) => !payment.reversedAt)
        ? 10_000
        : false,
  });
  const pendingPayPalPayment = payPalActivity.data?.pending;
  const { refetch: refetchInvoice } = invoiceQuery;
  useEffect(() => {
    if (
      invoice &&
      payPalActivity.data?.managedPayments.some((payment) => {
        const recorded = invoice.payments.find(({ id }) => id === payment.id);
        return (
          recorded?.amountCents !== payment.amountCents || Boolean(recorded?.reversedAt) !== Boolean(payment.reversedAt)
        );
      })
    ) {
      void refetchInvoice();
      void queryClient.invalidateQueries({
        queryKey: ["activityEvents", "list", { subjectType: "invoice", subjectId: invoiceId }],
      });
    }
  }, [invoice, invoiceId, payPalActivity.data, queryClient, refetchInvoice]);
  const invoiceRows = invoicesQuery.data ?? [];
  const [collapsedPropertyIds, setCollapsedPropertyIds] = useState<Set<number>>(new Set());
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const activityQuery = useQuery({
    queryKey: ["activityEvents", "list", { subjectType: "invoice", subjectId: invoiceId, limit: 50 }],
    queryFn: () => apiClient.activityEvents.list.query({ subjectType: "invoice", subjectId: invoiceId, limit: 50 }),
    enabled: isHistoryOpen && invoiceId > 0,
  });
  const activityEvents = (activityQuery.data ?? []) as InvoiceActivityEvent[];

  function toggleProperty(propertyId: number) {
    setCollapsedPropertyIds((current) => {
      const next = new Set(current);
      if (next.has(propertyId)) next.delete(propertyId);
      else next.add(propertyId);
      return next;
    });
  }

  return (
    <InvoiceDetailContainer embedded={isEmbedded}>
      <section className={isEmbedded ? "" : "lg:pl-[var(--parcelis-sidebar-width)]"}>
        {isEmbedded ? null : (
          <header className="parcelis-mobile-nav-header flex min-h-16 items-center justify-between gap-4 border-b border-parcelis-border bg-white px-4 dark:bg-parcelis-slate md:px-8">
            <Button asChild className="min-w-40" variant="secondary">
              <Link href="/income">
                <ArrowLeft className="h-4 w-4" />
                Income
              </Link>
            </Button>
            {invoice ? <InvoiceActions invoice={invoice} /> : null}
          </header>
        )}
        <div className={isEmbedded ? "p-0" : "parcelis-page-shell max-w-none"}>
          {isEmbedded && invoice ? (
            <div className="flex justify-end border-b border-parcelis-border bg-white p-4 dark:bg-parcelis-slate">
              <InvoiceActions invoice={invoice} />
            </div>
          ) : null}
          {invoiceQuery.isLoading ? (
            <LoadingState label="Loading invoice…" />
          ) : invoiceQuery.error ? (
            <Card>
              <CardContent>
                Unable to load this invoice. Please try again.
                <Button
                  className="ml-3"
                  size="sm"
                  type="button"
                  variant="secondary"
                  onClick={() => invoiceQuery.refetch()}
                >
                  Retry
                </Button>
              </CardContent>
            </Card>
          ) : !invoice ? (
            <Card>
              <CardContent>Invoice not found.</CardContent>
            </Card>
          ) : (
            (() => {
              const paidCents = Math.max(invoice.amountCents - invoice.balanceCents, 0);
              const payments = invoice.payments ?? [];
              const invoiceLabel = formatInvoiceNumber(invoice.invoiceNumber);
              const stamp = getInvoiceStamp(invoice);
              const items = invoice.items.length
                ? invoice.items
                : [
                    {
                      id: 0,
                      item: "Rent",
                      description: `Rent for ${formatDate(invoice.periodStartsOn)}`,
                      quantity: 1,
                      rateCents: invoice.amountCents,
                      amountCents: invoice.amountCents,
                    },
                  ];
              return (
                <div className={`relative flex flex-col gap-5 ${isEmbedded ? "" : "lg:pl-65"}`}>
                  <div
                    className={isEmbedded ? "min-w-0 flex-1 space-y-5" : "contents lg:block lg:min-w-0 lg:space-y-5"}
                  >
                    <Card
                      className={`${isEmbedded ? "relative overflow-hidden" : "contents lg:block"} dark:bg-parcelis-slate dark:text-parcelis-porcelain`}
                    >
                      <section
                        className={`grid gap-6 bg-parcelis-charcoal p-6 text-white md:grid-cols-[1.2fr_1fr] md:p-8 ${isEmbedded ? "" : "min-w-0 rounded-lg lg:rounded-b-none"}`}
                      >
                        <div>
                          <div className="flex items-center gap-3 text-parcelis-green">
                            <FileText className="h-5 w-5" />
                            <p className="text-sm font-semibold uppercase tracking-[0.18em]">
                              {invoice.isSecurityDeposit ? "Security deposit invoice" : "Invoice"}
                            </p>
                          </div>
                          <h1 className="mt-4 text-3xl font-bold md:text-4xl">{invoiceLabel}</h1>
                          <p className="mt-2 text-sm text-white/70">
                            Unit {invoice.lease.unitLabel}
                            {invoice.isSecurityDeposit ? null : (
                              <>
                                {" "}
                                · {formatDate(invoice.periodStartsOn)} — {formatDate(invoice.periodEndsOn)}
                              </>
                            )}
                          </p>
                          {stamp ? (
                            <div className="mt-5 flex justify-center md:justify-start">
                              <div
                                className={`pointer-events-none select-none rotate-[-12deg] rounded-lg border-4 px-5 py-1.5 text-3xl font-black uppercase tracking-widest opacity-80 ${stamp.className}`}
                              >
                                {stamp.label}
                              </div>
                            </div>
                          ) : null}
                        </div>
                        <div className="grid grid-cols-2 gap-3 text-sm">
                          <div className="rounded-md bg-white/10 p-3">
                            <p className="text-white/65">Invoice generated on</p>
                            <p className="mt-1 font-semibold">{formatDate(invoice.createdAt)}</p>
                          </div>
                          <div className="rounded-md bg-white/10 p-3">
                            <p className="text-white/65">Due</p>
                            <p className="mt-1 font-semibold">{formatDate(invoice.dueOn)}</p>
                          </div>
                          <div className="rounded-md bg-white/10 p-3">
                            <p className="text-white/65">Balance</p>
                            <p className="mt-1 text-lg font-bold">{formatCurrency(invoice.balanceCents, invoice.currencyCode)}</p>
                          </div>
                        </div>
                      </section>
                      {isEmbedded ? null : (
                        <div className="lg:absolute lg:inset-y-0 lg:left-0 lg:w-60 lg:[&>aside]:h-full">
                          <NavigationRail title="Properties">
                            <div className="space-y-1">
                              {Array.from(
                                invoiceRows.reduce((groups, item) => {
                                  const group = groups.get(item.property.id) ?? {
                                    name: item.property.name,
                                    invoices: [] as typeof invoiceRows,
                                  };
                                  group.invoices.push(item);
                                  groups.set(item.property.id, group);
                                  return groups;
                                }, new Map<number, { name: string; invoices: typeof invoiceRows }>()),
                              ).map(([propertyId, property]) => (
                                <div key={propertyId}>
                                  <div className="flex items-center gap-1 rounded-md hover:bg-parcelis-porcelain">
                                    <button
                                      aria-label={`Toggle ${property.name} invoices`}
                                      className="grid h-8 w-8 place-items-center text-parcelis-gray"
                                      onClick={() => toggleProperty(propertyId)}
                                      type="button"
                                    >
                                      <ChevronRight
                                        className={`h-4 w-4 transition-transform ${collapsedPropertyIds.has(propertyId) ? "" : "rotate-90"}`}
                                      />
                                    </button>
                                    <Link
                                      className="min-w-0 flex-1 py-2 pr-2 text-sm font-semibold text-parcelis-charcoal"
                                      href={getPropertyLink(propertyId)}
                                    >
                                      {property.name}
                                    </Link>
                                  </div>
                                  {collapsedPropertyIds.has(propertyId) ? null : (
                                    <div className="ml-3 border-l border-parcelis-border pl-2">
                                      {Array.from(
                                        property.invoices.reduce((groups, item) => {
                                          const rows = groups.get(item.lease.unitLabel) ?? [];
                                          rows.push(item);
                                          groups.set(item.lease.unitLabel, rows);
                                          return groups;
                                        }, new Map<string, typeof property.invoices>()),
                                      ).map(([unitLabel, invoices]) => (
                                        <div className="py-1" key={unitLabel}>
                                          <p className="px-2 py-1 text-xs font-semibold text-parcelis-gray">
                                            Unit {unitLabel}
                                          </p>
                                          {invoices.map((item) => (
                                            <Link
                                              className={`block rounded-md px-2 py-1.5 text-xs font-medium ${item.id === invoice.id ? "bg-parcelis-green/20 text-parcelis-charcoal" : "text-parcelis-gray hover:bg-parcelis-porcelain"}`}
                                              href={getInvoiceLink(item.id)}
                                              key={item.id}
                                            >
                                              {formatInvoiceNumber(item.invoiceNumber)}
                                            </Link>
                                          ))}
                                        </div>
                                      ))}
                                    </div>
                                  )}
                                </div>
                              ))}
                            </div>
                          </NavigationRail>
                        </div>
                      )}
                      <CardContent
                        className={`p-0 ${isEmbedded ? "" : "min-w-0 overflow-hidden rounded-lg border border-parcelis-border bg-white lg:rounded-t-none lg:border-0 dark:bg-parcelis-slate"}`}
                      >
                        <section className="grid gap-5 border-b border-parcelis-border p-6 md:grid-cols-3">
                          <div>
                            <p className="text-xs font-semibold uppercase tracking-wide text-parcelis-gray">
                              Billed to
                            </p>
                            <div className="mt-3 flex items-center gap-3">
                              <UserRound className="h-5 w-5 text-parcelis-green" />
                              <Link
                                className="font-semibold text-parcelis-charcoal hover:text-parcelis-green"
                                href={`/tenants/${invoice.tenant.id}`}
                              >
                                {invoice.tenant.firstName} {invoice.tenant.lastName}
                              </Link>
                            </div>
                          </div>
                          <div>
                            <p className="text-xs font-semibold uppercase tracking-wide text-parcelis-gray">Property</p>
                            <div className="mt-3 flex items-center gap-3">
                              <Building2 className="h-5 w-5 text-parcelis-green" />
                              <Link
                                className="font-semibold text-parcelis-charcoal hover:text-parcelis-green"
                                href={getPropertyLink(invoice.property.id)}
                              >
                                {invoice.property.name}
                              </Link>
                            </div>
                            <p className="mt-2 pl-8 text-sm text-parcelis-gray">Unit {invoice.lease.unitLabel}</p>
                          </div>
                          <div>
                            <p className="text-xs font-semibold uppercase tracking-wide text-parcelis-gray">
                              Invoice status
                            </p>
                            <span
                              className={`mt-3 inline-flex rounded-md px-2.5 py-1 text-sm font-semibold ${invoiceStatusClass(invoice.status)}`}
                            >
                              {invoice.status.toUpperCase()}
                            </span>
                          </div>
                        </section>
                        <section className="p-6">
                          <div className="mb-4 flex items-center gap-2">
                            <CalendarDays className="h-4 w-4 text-parcelis-green" />
                            <h2 className="font-semibold text-parcelis-charcoal">Charges</h2>
                          </div>
                          <div className="overflow-x-auto">
                            <table className="w-full min-w-[720px] text-sm">
                              <thead className="border-b border-parcelis-border text-left text-xs uppercase text-parcelis-gray">
                                <tr>
                                  <th className="pb-3 font-semibold">Item</th>
                                  <th className="pb-3 font-semibold">Description</th>
                                  <th className="pb-3 text-right font-semibold">Quantity</th>
                                  <th className="pb-3 text-right font-semibold">Rate</th>
                                  <th className="pb-3 text-right font-semibold">Amount</th>
                                </tr>
                              </thead>
                              <tbody>
                                {items.map((item) => (
                                  <tr className="border-b border-parcelis-border" key={item.id}>
                                    <td className="py-4 font-semibold text-parcelis-charcoal">{item.item}</td>
                                    <td className="py-4 text-parcelis-gray">{item.description ?? "—"}</td>
                                    <td className="py-4 text-right text-parcelis-gray">{item.quantity}</td>
                                    <td className="py-4 text-right text-parcelis-gray">
                                      {formatCurrency(item.rateCents, invoice.currencyCode)}
                                    </td>
                                    <td className="py-4 text-right font-semibold text-parcelis-charcoal">
                                      {formatCurrency(item.amountCents, invoice.currencyCode)}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </section>
                        <section className="border-t border-parcelis-border bg-parcelis-porcelain/60 p-6 dark:bg-white/5">
                          <div>
                            <div className="flex items-center gap-3">
                              <h2 className="font-semibold text-parcelis-charcoal">Payment activity</h2>
                              <span className="rounded-full bg-parcelis-green/20 px-2 py-0.5 text-xs font-semibold text-parcelis-charcoal">
                                Payments received {payments.filter((payment) => !payment.reversedAt).length}
                              </span>
                            </div>
                            {payPalActivity.isError ? (
                              <div className="mt-3 flex items-center gap-3 text-sm text-red-700">
                                <span>PayPal activity could not be checked.</span>
                                <Button
                                  size="sm"
                                  type="button"
                                  variant="secondary"
                                  onClick={() => void payPalActivity.refetch()}
                                >
                                  Retry
                                </Button>
                              </div>
                            ) : null}
                            {payments.length || pendingPayPalPayment ? (
                              <div className="mt-3 overflow-x-auto">
                                <table className="w-full min-w-[520px] text-sm">
                                  <thead className="text-left text-xs uppercase text-parcelis-gray">
                                    <tr>
                                      <th className="pb-2 font-semibold">Payer</th>
                                      <th className="pb-2 font-semibold">Paid on</th>
                                      <th className="pb-2 font-semibold">Method</th>
                                      <th className="pb-2 text-right font-semibold">Amount</th>
                                      <th className="w-10 pb-2" />
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {pendingPayPalPayment ? (
                                      <tr className="border-t border-parcelis-border">
                                        <td className="py-3 font-medium text-parcelis-charcoal">
                                          {pendingPayPalPayment.tenant.firstName} {pendingPayPalPayment.tenant.lastName}
                                        </td>
                                        <td className="py-3 text-parcelis-gray">—</td>
                                        <td className="py-3 text-parcelis-gray">
                                          PayPal <span className="ml-1 font-semibold">Pending</span>
                                          {pendingPayPalPayment.needsReview ? (
                                            <div className="mt-1 text-xs">Needs review</div>
                                          ) : null}
                                        </td>
                                        <td className="py-3 text-right font-semibold text-parcelis-charcoal">
                                          {formatCurrency(
                                            pendingPayPalPayment.amountCents,
                                            pendingPayPalPayment.currencyCode,
                                          )}
                                        </td>
                                        <td />
                                      </tr>
                                    ) : null}
                                    {payments.map((payment) => (
                                      <tr className="border-t border-parcelis-border" key={payment.id}>
                                        <td className="py-3 font-medium text-parcelis-charcoal">
                                          {payment.tenant.firstName} {payment.tenant.lastName}
                                        </td>
                                        <td className="py-3 text-parcelis-gray">{formatDate(payment.paidOn)}</td>
                                        <td className="py-3 text-parcelis-gray">
                                          {formatPaymentMethod(payment.paymentMethod)}
                                          {payment.reversedAt ? (
                                            <div className="mt-1 text-xs text-red-700">
                                              Reversed {formatDateTime(payment.reversedAt)} by {payment.reversedByName}:{" "}
                                              {payment.reversalReason}
                                            </div>
                                          ) : null}
                                        </td>
                                        <td className="py-3 text-right font-semibold text-parcelis-charcoal">
                                          {formatCurrency(payment.amountCents, invoice.currencyCode)}
                                        </td>
                                        <td className="py-2 pl-2 text-right">
                                          {!payment.reversedAt &&
                                          (payment.paymentMethod !== "paypal" ||
                                            (payPalActivity.isSuccess &&
                                              !payPalActivity.data.managedPayments.some(({ id }) => id === payment.id))) ? (
                                            <ReversePaymentButton invoiceId={invoice.id} paymentId={payment.id} />
                                          ) : null}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            ) : (
                              <p className="mt-2 text-sm text-parcelis-gray">
                                No payments have been recorded for this invoice.
                              </p>
                            )}
                          </div>
                          <dl className="ml-auto mt-6 w-full max-w-xs space-y-2 rounded-md border border-parcelis-border bg-white p-4 text-sm dark:bg-parcelis-slate">
                            <div className="flex justify-between">
                              <dt className="text-parcelis-gray">Invoice total</dt>
                              <dd className="font-semibold text-parcelis-charcoal dark:text-white">
                                {formatCurrency(invoice.amountCents, invoice.currencyCode)}
                              </dd>
                            </div>
                            <div className="flex justify-between">
                              <dt className="text-parcelis-gray">Paid</dt>
                              <dd className="font-semibold text-parcelis-charcoal dark:text-white">
                                {formatCurrency(paidCents, invoice.currencyCode)}
                              </dd>
                            </div>
                            <div className="flex justify-between border-t border-parcelis-border pt-3 text-base">
                              <dt className="font-semibold text-parcelis-charcoal dark:text-white">
                                Remaining balance
                              </dt>
                              <dd className="font-bold text-parcelis-charcoal dark:text-white">
                                {formatCurrency(invoice.balanceCents, invoice.currencyCode)}
                              </dd>
                            </div>
                          </dl>
                        </section>
                      </CardContent>
                    </Card>
                    <Card>
                      <button
                        aria-expanded={isHistoryOpen}
                        className="flex w-full items-center justify-between gap-4 p-6 text-left"
                        onClick={() => setIsHistoryOpen((open) => !open)}
                        type="button"
                      >
                        <div>
                          <h2 className="font-semibold text-parcelis-charcoal dark:text-white">Invoice history</h2>
                          <p className="mt-1 text-sm text-parcelis-gray">
                            Changes and payment activity for this invoice.
                          </p>
                        </div>
                        <ChevronDown
                          className={`h-5 w-5 text-parcelis-gray transition-transform ${isHistoryOpen ? "rotate-180" : ""}`}
                        />
                      </button>
                      {isHistoryOpen ? (
                        <CardContent className="border-t border-parcelis-border p-0">
                          {activityQuery.isLoading ? (
                            <LoadingState className="min-h-28" label="Loading invoice history…" />
                          ) : activityQuery.error ? (
                            <p className="p-6 text-sm font-medium text-red-700">
                              Unable to load invoice history. Please try again.
                            </p>
                          ) : activityEvents.length ? (
                            <ul className="divide-y divide-parcelis-border">
                              {activityEvents.map((event) => (
                                <li
                                  className="flex flex-col gap-1 p-6 text-sm md:flex-row md:items-center md:justify-between"
                                  key={event.id}
                                >
                                  <div>
                                    <p className="font-semibold text-parcelis-charcoal dark:text-white">
                                      {event.action === "invoice.payment_recorded"
                                        ? "Payment received"
                                        : formatActivityAction(event.action)}
                                    </p>
                                    <p className="mt-1 text-xs font-semibold text-parcelis-green">
                                      {event.subjectReference}
                                    </p>
                                    {getActivityMessage(event, invoice.currencyCode) ? (
                                      <p className="mt-1 text-parcelis-gray">{getActivityMessage(event, invoice.currencyCode)}</p>
                                    ) : null}
                                  </div>
                                  <time className="shrink-0 text-parcelis-gray">{formatDateTime(event.createdAt)}</time>
                                </li>
                              ))}
                            </ul>
                          ) : (
                            <p className="p-6 text-sm text-parcelis-gray">No invoice history has been recorded yet.</p>
                          )}
                        </CardContent>
                      ) : null}
                    </Card>
                  </div>
                </div>
              );
            })()
          )}
        </div>
      </section>
    </InvoiceDetailContainer>
  );
}

function InvoiceDetailContainer({ children, embedded }: { children: ReactNode; embedded: boolean }) {
  if (embedded) {
    return <section className="bg-parcelis-porcelain dark:bg-parcelis-slate">{children}</section>;
  }

  return <main className="min-h-screen bg-parcelis-porcelain dark:bg-parcelis-slate">{children}</main>;
}
