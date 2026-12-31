import type { Lease } from "@parcelis/schemas";
import { Badge } from "@parcelis/ui";

function formatStatus(value: string) {
  return value
    .split("_")
    .map((part) => `${part[0] ?? ""}${part.slice(1)}`.replace(/^./, (character) => character.toUpperCase()))
    .join(" ");
}
const neutralStatusClass = "border-transparent bg-parcelis-gray/10 text-parcelis-gray";
const leaseStatusBadges = {
  draft: {
    label: "Draft",
    className: "border-parcelis-border bg-transparent text-parcelis-gray",
    dotClassName: "bg-current",
  },
  scheduled: {
    label: "Scheduled",
    className: "border-transparent bg-blue-500/10 text-blue-700 dark:bg-blue-400/15 dark:text-blue-300",
    dotClassName: "bg-current",
  },
  active: {
    label: "Active",
    className: "border-transparent bg-parcelis-green/15 text-parcelis-charcoal",
    dotClassName: "bg-parcelis-green",
  },
  notice: {
    label: "Notice",
    className: "border-transparent bg-amber-500/10 text-amber-800 dark:bg-amber-400/15 dark:text-amber-300",
    dotClassName: "bg-current",
  },
  ended: {
    label: "Ended",
    className: neutralStatusClass,
    dotClassName: "bg-current",
  },
} satisfies Record<Lease["status"], { label: string; className: string; dotClassName: string }>;

export function LeaseStatusBadge({ status }: { status: Lease["status"] }) {
  const badge = Object.hasOwn(leaseStatusBadges, status)
    ? leaseStatusBadges[status]
    : { label: formatStatus(status), className: neutralStatusClass, dotClassName: "bg-current" };

  return (
    <Badge className={`h-6 w-fit gap-1.5 whitespace-nowrap ${badge.className}`} variant="secondary">
      <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-full ${badge.dotClassName}`} />
      {badge.label}
    </Badge>
  );
}
