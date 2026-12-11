import type { RentAgain } from "@parcelis/schemas";
import { Badge } from "@parcelis/ui";
import { formatDate } from "../lib/date";

const rentAgainMeta: Record<RentAgain, { label: string; className: string }> = {
  YES: {
    label: "Yes",
    className: "border-transparent bg-parcelis-green/15 text-parcelis-charcoal dark:text-parcelis-porcelain",
  },
  NO: {
    label: "No",
    className: "border-transparent bg-red-100 text-red-700 dark:bg-red-950/50 dark:text-red-300",
  },
  REVIEW: {
    label: "Review",
    className: "border-transparent bg-amber-500/15 text-amber-800 dark:bg-amber-400/15 dark:text-amber-300",
  },
};

export function formatRentAgainLabel(rentAgain: RentAgain | null | undefined) {
  return rentAgain ? rentAgainMeta[rentAgain].label : "Not assessed";
}

export function TenantRerentalAssessment({
  rentAgain,
  rentAgainReason,
  rentAgainChangedAt,
  rentAgainChangedByName,
}: {
  rentAgain: RentAgain | null | undefined;
  rentAgainReason?: string | null;
  rentAgainChangedAt?: Date | string | null;
  rentAgainChangedByName?: string | null;
}) {
  const meta = rentAgain ? rentAgainMeta[rentAgain] : null;
  const formattedDate = rentAgainChangedAt ? formatDate(rentAgainChangedAt) : null;
  const changedMeta =
    formattedDate && rentAgainChangedByName
      ? `Updated ${formattedDate} by ${rentAgainChangedByName}`
      : formattedDate
        ? `Updated ${formattedDate}`
        : rentAgainChangedByName
          ? `Updated by ${rentAgainChangedByName}`
          : null;

  return (
    <div className="space-y-1.5 text-sm">
      <p className="text-parcelis-gray">Eligible to re-rent</p>
      <div>
        {meta ? (
          <Badge className={meta.className}>{meta.label}</Badge>
        ) : (
          <span className="font-semibold text-parcelis-charcoal">Not assessed</span>
        )}
      </div>
      {rentAgainReason ? <p className="break-words text-parcelis-charcoal">{rentAgainReason}</p> : null}
      {changedMeta ? <p className="text-xs text-parcelis-gray">{changedMeta}</p> : null}
    </div>
  );
}
