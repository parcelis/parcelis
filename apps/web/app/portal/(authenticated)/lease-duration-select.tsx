"use client";

import { Select } from "@parcelis/ui";
import { CalendarClock } from "lucide-react";
import { useId } from "react";
import { formatDate } from "@/lib/date";
import { formatLeaseEndDate } from "@/lib/format";
import type { TenantPortalLease } from "./tenant-details";

export function LeaseDurationSelect({
  leases,
  value,
  onChange,
}: {
  leases: Pick<TenantPortalLease, "id" | "startsOn" | "endsOn" | "termType">[];
  value?: number;
  onChange?: (id: number) => void;
}) {
  const id = useId();

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
      <label className="flex items-center gap-2 text-sm font-semibold uppercase text-parcelis-gray" htmlFor={id}>
        <CalendarClock aria-hidden="true" className="size-5 shrink-0 text-parcelis-green" />
        Lease Duration
      </label>
      <Select
        className="min-w-48"
        defaultValue={value === undefined ? (leases[0]?.id ?? "") : undefined}
        disabled={!leases.length}
        id={id}
        onChange={onChange && ((event) => onChange(Number(event.currentTarget.value)))}
        value={value}
      >
        {leases.length ? (
          leases.map((lease) => (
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
  );
}
