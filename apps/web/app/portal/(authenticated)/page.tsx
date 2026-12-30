import type { AppRouter } from "@parcelis/api/router";
import { formatInvoiceNumber } from "@parcelis/schemas";
import {
  Badge,
  Button,
  Card,
  Select,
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
import { createTRPCProxyClient, httpLink, TRPCClientError } from "@trpc/client";
import { Coins, Info, ScrollText } from "lucide-react";
import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { formatDate } from "@/lib/date";
import { formatCurrency, formatLabel, formatLeaseEndDate } from "@/lib/format";
import { LocalTimeClock } from "@/components/local-time-clock";
import { PortalSignOutButton } from "./sign-out-button";

async function loadOverview() {
  const cookie = (await headers()).get("cookie");
  if (!cookie) redirect("/portal/login");

  const apiUrl = process.env.API_INTERNAL_URL || process.env.NEXT_PUBLIC_API_URL || "http://localhost:40010";
  const client = createTRPCProxyClient<AppRouter>({
    links: [
      httpLink({
        url: `${apiUrl}/trpc`,
        headers: { cookie },
        fetch: (url, options) => fetch(url, { ...options, cache: "no-store" }),
      }),
    ],
  });
  try {
    return await client.tenantPortal.overview.query();
  } catch (error) {
    if (error instanceof TRPCClientError && error.data?.code === "UNAUTHORIZED") redirect("/portal/login");
    return null;
  }
}

export default async function PortalDashboardPage() {
  const overview = await loadOverview();
  const organizationNames = [...new Set(overview?.profiles.map(({ organization }) => organization.name))].join(" · ");
  const timeZones = [...new Set(overview?.profiles.map(({ organization }) => organization.timeZone) ?? [])];
  const now = new Date().toISOString();
  const totalsByCurrency = new Map<string, number>();
  for (const invoice of overview?.payableInvoices ?? []) {
    totalsByCurrency.set(invoice.currencyCode, (totalsByCurrency.get(invoice.currencyCode) ?? 0) + invoice.balanceCents);
  }

  return (
    <main className="flex-1 transition-[padding] duration-200 lg:pl-[var(--parcelis-sidebar-width)]">
      <header className="parcelis-mobile-nav-header sticky top-0 z-10 flex min-h-16 items-center justify-between gap-2 border-b border-parcelis-border bg-white/90 px-4 py-2 backdrop-blur sm:gap-3 md:px-8">
        <h1 className="min-w-0 flex-1 break-words text-lg font-semibold text-parcelis-charcoal">
          {overview ? `Welcome, ${overview.name}` : "Tenant portal"}
        </h1>
        {organizationNames ? (
          <div className="flex min-w-0 flex-1 flex-col items-center gap-1 text-center">
            <p className="break-words text-sm font-semibold text-parcelis-charcoal">{organizationNames}</p>
            <div className="flex flex-wrap justify-center gap-x-3 gap-y-1">
              {timeZones.map((timeZone) => (
                <LocalTimeClock initialNow={now} key={timeZone} timeZone={timeZone} />
              ))}
            </div>
          </div>
        ) : null}
        <div className="flex flex-col items-end gap-2 sm:flex-1 sm:flex-row sm:items-center sm:justify-end sm:gap-3">
          <PortalSignOutButton />
        </div>
      </header>
      <div className="parcelis-page-shell">
        {overview ? (
          <div className="flex flex-col gap-4">
            <Card className="flex flex-wrap items-center justify-between gap-x-8 gap-y-4 px-5 py-4">
              <div className="flex flex-col items-center gap-2 text-center font-semibold uppercase tabular-nums text-parcelis-charcoal">
                <div className="flex items-center gap-2">
                  <Coins aria-hidden="true" className="size-5 shrink-0 text-parcelis-green" />
                  <span>
                    Payable Now ({overview.payableInvoiceCount}{" "}
                    {overview.payableInvoiceCount === 1 ? "invoice" : "invoices"})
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
                        <TooltipContent>Total amount due for open and overdue invoices.</TooltipContent>
                      </Tooltip>
                    </TooltipProvider>
                  </div>
                )}
              </div>
              <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
                <label
                  className="flex items-center gap-2 text-sm font-semibold uppercase text-parcelis-gray"
                  htmlFor="portal-lease-duration"
                >
                  <ScrollText aria-hidden="true" className="size-5 shrink-0 text-parcelis-green" />
                  Lease Duration
                </label>
                <Select
                  className="min-w-48"
                  defaultValue={overview.leases[0]?.id.toString() ?? ""}
                  disabled={!overview.leases.length}
                  id="portal-lease-duration"
                >
                  {overview.leases.length ? (
                    overview.leases.map((lease) => (
                      <option key={lease.id} value={lease.id}>
                        {lease.startsOn ? formatDate(lease.startsOn) : "Start date not set"}
                        {" – "}
                        {lease.termType === "month_to_month" && !lease.endsOn
                          ? "MtM"
                          : formatLeaseEndDate(lease.endsOn, lease.termType)}
                      </option>
                    ))
                  ) : (
                    <option value="">No leases</option>
                  )}
                </Select>
              </div>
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
                  {overview.payableInvoices.length ? (
                    overview.payableInvoices.map((invoice) => (
                      <TableRow className="border-parcelis-border" key={invoice.invoiceNumber}>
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
        ) : (
          <div className="flex flex-col items-start gap-3">
            <p role="alert" className="text-sm text-destructive">
              Could not load your tenant profiles.
            </p>
            <Button variant="secondary" asChild>
              <a href="/portal">Try again</a>
            </Button>
          </div>
        )}
      </div>
    </main>
  );
}
