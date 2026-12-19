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

const calendarDate = (value: Date | string) =>
  typeof value === "string" ? value.slice(0, 10) : value.toISOString().slice(0, 10);

export function addCalendarDays(date: string, days: number) {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function leaseSourceHasEnded(
  source: { status: string; termType: string | null; endsOn: Date | string | null },
  today: string,
) {
  if (source.status === "ended") return true;
  return source.termType === "fixed" && source.endsOn !== null && calendarDate(source.endsOn) < today;
}

export type RenewalDateGuidance = {
  nextDay: string | null;
  blockedMessage: string | null;
  gap: { from: string; to: string } | null;
  backdated: boolean;
  backdatedAllowed: boolean;
};

export function getRenewalDateGuidance(input: {
  status: string;
  termType: string | null;
  endsOn: Date | string | null;
  startsOn: string | null;
  today: string;
}): RenewalDateGuidance {
  const endsOn = input.endsOn ? calendarDate(input.endsOn) : null;
  const nextDay = endsOn ? addCalendarDays(endsOn, 1) : null;
  const startsOn = input.startsOn || null;
  const hasEnded = leaseSourceHasEnded(input, input.today);
  let blockedMessage: string | null = null;
  if (startsOn && endsOn && startsOn <= endsOn) {
    blockedMessage = "The renewal must start after the existing lease ends.";
  } else if (startsOn && startsOn < input.today && !hasEnded) {
    blockedMessage = "The renewal cannot start in the past before the lease ends.";
  }
  return {
    nextDay,
    blockedMessage,
    gap: startsOn && nextDay && startsOn > nextDay ? { from: nextDay, to: addCalendarDays(startsOn, -1) } : null,
    backdated: Boolean(startsOn && startsOn < input.today),
    backdatedAllowed: hasEnded,
  };
}

export function getRenewalEligibility(
  lease: LeaseRenewalEligibilityInput,
  options: { hasUnitDraft?: boolean; hasOverlap?: boolean } = {},
): RenewalEligibility {
  if (lease.archivedAt) return blocked("archived", "Unarchive this lease before renewing.");
  if (lease.status === "draft") return blocked("draft", "Finalize this lease first.");
  if (lease.renewal) {
    const linkedRenewal = {
      id: lease.renewal.id,
      status: lease.renewal.status,
      leaseDraftKey: lease.renewal.leaseDraftKey,
      archivedAt: lease.renewal.archivedAt
        ? typeof lease.renewal.archivedAt === "string"
          ? lease.renewal.archivedAt
          : lease.renewal.archivedAt.toISOString()
        : null,
    };
    if (lease.renewal.archivedAt) {
      return {
        allowed: false,
        reasonCode: "linked_renewal_archived",
        reason: "Open the archived renewal and unarchive it.",
        linkedRenewal,
      };
    }
    return { allowed: true, linkedRenewal };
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
