import { formatLabel } from "@/lib/format";

function statusBadgeClass(status: string) {
  if (status === "new") return "bg-parcelis-green/15 text-parcelis-charcoal";
  if (status === "in_progress") return "bg-sky-500/15 text-sky-700 dark:text-sky-300";
  if (status === "pending") return "bg-amber-500/15 text-amber-700 dark:text-amber-300";
  if (status === "scheduled") return "bg-violet-500/15 text-violet-700 dark:text-violet-300";
  if (status === "resolved") return "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300";
  if (status === "canceled") return "bg-red-500/15 text-red-700 dark:text-red-300";
  return "bg-parcelis-porcelain text-parcelis-gray";
}

export function MaintenanceStatusBadge({ status }: { status: string }) {
  return (
    <span className={`whitespace-nowrap rounded-md px-2 py-1 text-xs font-semibold ${statusBadgeClass(status)}`}>
      {formatLabel(status)}
    </span>
  );
}
