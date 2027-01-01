"use client";

import { formatInvoiceNumber } from "@parcelis/schemas";
import {
  Badge,
  Card,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@parcelis/ui";
import { Coins, Info } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { formatDate } from "@/lib/date";
import { formatCurrency, formatLabel } from "@/lib/format";
import { LeaseDurationSelect } from "./lease-duration-select";
import type { TenantPortalLease, TenantPortalOverview } from "./tenant-details";

export function PayableInvoices({
  leases,
  payableInvoices,
}: {
  leases: Pick<TenantPortalLease, "id" | "startsOn" | "endsOn" | "termType">[];
  payableInvoices: TenantPortalOverview["payableInvoices"];
}) {
  const [selectedId, setSelectedId] = useState<number>();
  const selectedLeaseId = leases.find(({ id }) => id === selectedId)?.id ?? leases[0]?.id;
  const invoices =
    selectedLeaseId === undefined
      ? payableInvoices
      : payableInvoices.filter(({ leaseId }) => leaseId === selectedLeaseId);
  const totalsByCurrency = new Map<string, number>();
  for (const invoice of invoices) {
    totalsByCurrency.set(
      invoice.currencyCode,
      (totalsByCurrency.get(invoice.currencyCode) ?? 0) + invoice.balanceCents,
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <Card className="flex flex-wrap items-center justify-between gap-x-8 gap-y-4 px-5 py-4">
        <div className="flex flex-col items-center gap-2 text-center font-semibold uppercase tabular-nums text-parcelis-charcoal">
          <div className="flex items-center gap-2">
            <Coins aria-hidden="true" className="size-5 shrink-0 text-parcelis-green" />
            <span>
              Payable Now ({invoices.length} {invoices.length === 1 ? "invoice" : "invoices"})
            </span>
          </div>
          {totalsByCurrency.size > 0 && (
            <div className="flex items-center gap-2">
              <span className="text-2xl">
                {Array.from(totalsByCurrency, ([currency, cents]) => formatCurrency(cents, currency)).join(" · ")}
              </span>
              <TooltipProvider>
                <Tooltip>
                  <TooltipTrigger aria-label="About the total amount due" className="text-parcelis-gray">
                    <Info aria-hidden="true" className="size-4" />
                  </TooltipTrigger>
                  <TooltipContent>Total amount due for the open and overdue invoices shown below.</TooltipContent>
                </Tooltip>
              </TooltipProvider>
            </div>
          )}
        </div>
        <LeaseDurationSelect leases={leases} value={selectedLeaseId} onChange={setSelectedId} />
      </Card>
      <Card className="min-w-0 overflow-hidden">
        <Table aria-label="Payable invoices" className="whitespace-nowrap" wrapperClassName="max-h-80">
          <TableHeader>
            <TableRow className="border-parcelis-border bg-parcelis-porcelain">
              <TableHead scope="col">Invoice #</TableHead>
              <TableHead className="text-right" scope="col">
                Amount due
              </TableHead>
              <TableHead scope="col">Due date</TableHead>
              <TableHead scope="col">Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {invoices.length ? (
              invoices.map((invoice) => (
                <TableRow className="border-parcelis-border" key={invoice.id}>
                  <TableCell className="font-medium text-parcelis-charcoal">
                    <Link className="hover:text-parcelis-green" href={`/portal/invoices/${invoice.id}`}>
                      {formatInvoiceNumber(invoice.invoiceNumber)}
                    </Link>
                  </TableCell>
                  <TableCell className="text-right font-semibold tabular-nums text-parcelis-charcoal">
                    {formatCurrency(invoice.balanceCents, invoice.currencyCode)}
                  </TableCell>
                  <TableCell className="text-parcelis-gray">{formatDate(invoice.dueOn)}</TableCell>
                  <TableCell>
                    <Badge
                      variant="secondary"
                      className={
                        invoice.status === "overdue"
                          ? "border-transparent bg-red-100 text-red-700 dark:bg-red-950/50 dark:text-red-300"
                          : undefined
                      }
                    >
                      {formatLabel(invoice.status)}
                    </Badge>
                  </TableCell>
                </TableRow>
              ))
            ) : (
              <TableRow>
                <TableCell className="text-center text-parcelis-gray" colSpan={4}>
                  No payable invoices.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
          {totalsByCurrency.size > 0 && (
            <tfoot>
              {Array.from(totalsByCurrency, ([currency, cents]) => (
                <TableRow className="border-t border-parcelis-border font-semibold" key={currency}>
                  <TableHead scope="row">Total</TableHead>
                  <TableCell className="text-right tabular-nums text-parcelis-charcoal">
                    {formatCurrency(cents, currency)}
                  </TableCell>
                  <TableCell colSpan={2} />
                </TableRow>
              ))}
            </tfoot>
          )}
        </Table>
      </Card>
    </div>
  );
}
