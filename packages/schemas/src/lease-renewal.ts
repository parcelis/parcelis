export type RenewalEligibilityReasonCode =
  | "archived"
  | "draft"
  | "not_fixed"
  | "missing_end_date"
  | "month_to_month_continuation"
  | "missing_location"
  | "unit_draft"
  | "linked_renewal_archived"
  | "overlapping_lease"
  | "not_started";

export type RenewalEligibility = {
  allowed: boolean;
  reasonCode?: RenewalEligibilityReasonCode;
  reason?: string;
  linkedRenewal?: {
    id: number;
    status: string;
    leaseDraftKey: string;
    archivedAt: string | null;
  };
};

export type LeaseRenewalEligibilityInput = {
  id?: number;
  status: string;
  archivedAt: Date | string | null;
  termType: string | null;
  startsOn?: Date | string | null;
  endsOn: Date | string | null;
  continueMonthToMonthAfterEnd: boolean;
  propertyId: number | null;
  unitId: number | null;
  renewal?: {
    id: number;
    status: string;
    leaseDraftKey: string;
    archivedAt: Date | string | null;
  } | null;
};

const blocked = (reasonCode: RenewalEligibilityReasonCode, reason: string): RenewalEligibility => ({
  allowed: false,
  reasonCode,
  reason,
});

export function getRenewalEligibility(
  lease: LeaseRenewalEligibilityInput,
  options: { hasUnitDraft?: boolean; hasOverlap?: boolean } = {},
): RenewalEligibility {
  if (lease.archivedAt) return blocked("archived", "Unarchive this lease before renewing.");
  if (lease.status === "draft") return blocked("draft", "Finalize this lease first.");
  if (lease.renewal) {
    if (lease.renewal.archivedAt) {
      return blocked("linked_renewal_archived", "Open the archived renewal and unarchive it.");
    }
    return {
      allowed: true,
      linkedRenewal: {
        id: lease.renewal.id,
        status: lease.renewal.status,
        leaseDraftKey: lease.renewal.leaseDraftKey,
        archivedAt: null,
      },
    };
  }
  if (lease.termType !== "fixed") return blocked("not_fixed", "Use a fixed end date before renewing.");
  if (!lease.endsOn) return blocked("missing_end_date", "Use a fixed end date before renewing.");
  if (lease.continueMonthToMonthAfterEnd) {
    return blocked("month_to_month_continuation", "Turn off month-to-month continuation before starting a renewal.");
  }
  if (lease.propertyId === null || lease.unitId === null) {
    return blocked("missing_location", "A renewal requires a property and unit.");
  }
  if (options.hasUnitDraft) {
    return blocked("unit_draft", "Resume or discard the unit’s unfinished lease first.");
  }
  if (options.hasOverlap) {
    return blocked("overlapping_lease", "This unit already has a lease on the proposed start date.");
  }
  return { allowed: true };
}
