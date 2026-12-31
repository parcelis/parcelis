import { Card, CardContent, CardHeader } from "@parcelis/ui";
import { ScrollText } from "lucide-react";
import { LeaseStatusBadge } from "@/components/lease-status-badge";
import { formatDayOfMonth } from "@/lib/date";
import { formatCurrency } from "@/lib/format";
import { LeaseDurationSelect } from "../lease-duration-select";
import type { TenantPortalLease } from "../tenant-details";

const termDateFormatter = new Intl.DateTimeFormat("en-US", {
  month: "long",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

export function LeaseAgreementCard({
  lease,
  leases,
  onSelect,
}: {
  lease: TenantPortalLease;
  leases: TenantPortalLease[];
  onSelect: (id: number) => void;
}) {
  const termLabel = lease.termType === "fixed" ? "Fixed term" : lease.termType ? "Month-to-month" : "Not set";
  const endDate = lease.endsOn ? new Date(lease.endsOn) : null;
  const details = [
    {
      label: "Monthly rent",
      value: lease.monthlyRentCents === null ? "Not set" : formatCurrency(lease.monthlyRentCents, lease.currencyCode),
      description: `Due on the ${formatDayOfMonth(lease.rentDueDay)} of each month${lease.rentDueDay > 28 ? ", or the last day in shorter months" : ""}`,
    },
    {
      label: "Security deposit collected",
      value: formatCurrency(lease.depositCollectedCents, lease.currencyCode),
    },
  ];

  return (
    <Card aria-labelledby="lease-agreement-title" className="min-w-0 flex-1 lg:flex-[2]">
      <CardHeader className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="flex items-center gap-2 font-semibold text-parcelis-charcoal" id="lease-agreement-title">
            <ScrollText aria-hidden="true" className="size-5 shrink-0 text-parcelis-green" />
            Lease Agreement
          </h2>
          <LeaseStatusBadge status={lease.status} />
        </div>
        <LeaseDurationSelect leases={leases} value={lease.id} onChange={onSelect} />
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-col gap-1 border-b border-parcelis-border pb-4">
          <p className="text-sm font-semibold uppercase text-parcelis-gray">Lease term</p>
          <p className="text-2xl font-semibold text-parcelis-charcoal">{termLabel}</p>
          {endDate ? (
            <p className="text-sm text-parcelis-gray">
              {lease.status === "ended" ? "Ended on" : "Term ends on"}{" "}
              <time className="font-semibold text-parcelis-charcoal" dateTime={endDate.toISOString().slice(0, 10)}>
                {termDateFormatter.format(endDate)}
              </time>
            </p>
          ) : (
            lease.termType === "month_to_month" &&
            lease.status !== "ended" && <p className="text-sm text-parcelis-gray">Continues month to month</p>
          )}
        </div>
        <dl className="flex flex-wrap gap-x-8 gap-y-4">
          {details.map(({ label, value, description }) => (
            <div className="flex min-w-36 flex-1 flex-col gap-1" key={label}>
              <dt className="text-sm font-semibold uppercase text-parcelis-gray">{label}</dt>
              <dd className="font-semibold tabular-nums text-parcelis-charcoal">
                {value}
                {description && <p className="text-sm font-normal text-parcelis-gray">{description}</p>}
              </dd>
            </div>
          ))}
        </dl>
      </CardContent>
    </Card>
  );
}
