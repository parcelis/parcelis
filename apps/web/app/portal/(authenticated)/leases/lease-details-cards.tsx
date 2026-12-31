"use client";

import { useState } from "react";
import { PageRail } from "@/components/page-rail";
import { formatDate } from "@/lib/date";
import { formatCurrency, formatLeaseEndDate } from "@/lib/format";
import type { TenantPortalLease } from "../tenant-details";
import { LeaseAgreementCard } from "./lease-agreement-card";
import { PropertyDetailsCard } from "./property-details-card";

export function LeaseDetailsCards({ leases }: { leases: TenantPortalLease[] }) {
  const [selectedId, setSelectedId] = useState<number>();
  const lease =
    leases.find(({ id }) => id === selectedId) ?? leases.find(({ status }) => status === "active") ?? leases[0];

  if (!lease) return null;

  const { paymentTotals, currencyCode } = lease;
  const paymentMetrics = [
    { label: "Total paid", key: "paidCents" },
    { label: "Total overdue", key: "overdueCents" },
    { label: "Left to be paid", key: "outstandingCents" },
  ] as const;

  return (
    <>
      <PageRail
        description={lease.unit?.name ? `Unit ${lease.unit.name}` : null}
        eyebrow="Lease"
        title={lease.property?.name ?? "Lease details"}
      >
        <div className="flex flex-col gap-2 text-sm text-white/75">
          <dl className="flex flex-wrap gap-2">
            <div className="flex min-w-36 flex-1 flex-col-reverse rounded-md bg-white/10 p-3">
              <dt>Start date</dt>
              <dd className="text-2xl font-bold text-white">
                {lease.startsOn ? formatDate(lease.startsOn) : "Not set"}
              </dd>
            </div>
            <div className="flex min-w-36 flex-1 flex-col-reverse rounded-md bg-white/10 p-3">
              <dt>End date</dt>
              <dd className="text-2xl font-bold text-white">{formatLeaseEndDate(lease.endsOn, lease.termType)}</dd>
            </div>
          </dl>
          <dl className="flex flex-wrap gap-2">
            {paymentMetrics.map(({ label, key }) => (
              <div className="flex min-w-36 flex-1 flex-col-reverse rounded-md bg-white/10 p-3" key={key}>
                <dt>{label}</dt>
                <dd
                  className={`break-words text-2xl font-bold tabular-nums ${key === "overdueCents" && paymentTotals?.some((total) => total.overdueCents > 0) ? "text-red-400" : "text-white"}`}
                >
                  {paymentTotals?.length === 0
                    ? formatCurrency(0, currencyCode)
                    : (paymentTotals?.map((total) => formatCurrency(total[key], total.currencyCode)).join(" · ") ??
                      "Unavailable")}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      </PageRail>
      <div className="flex flex-col gap-4 lg:flex-row">
        <LeaseAgreementCard lease={lease} leases={leases} onSelect={setSelectedId} />
        <PropertyDetailsCard lease={lease} />
      </div>
    </>
  );
}
