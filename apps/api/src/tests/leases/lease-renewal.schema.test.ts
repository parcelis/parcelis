import assert from "node:assert/strict";
import test from "node:test";
import { getRenewalEligibility } from "@parcelis/schemas";

const baseLease = {
  id: 1,
  status: "active",
  archivedAt: null,
  termType: "fixed",
  startsOn: new Date("2025-01-01"),
  endsOn: new Date("2025-12-31"),
  continueMonthToMonthAfterEnd: false,
  propertyId: 2,
  unitId: 3,
  renewal: null,
};

test("renewal eligibility allows active, notice, ended, and scheduled fixed leases", () => {
  for (const status of ["active", "notice", "ended", "scheduled"]) {
    assert.deepEqual(getRenewalEligibility({ ...baseLease, status }), { allowed: true });
  }
});

test("renewal eligibility blocks invalid sources with next-step reasons", () => {
  for (const [name, lease, reasonCode, reason] of [
    ["archived", { ...baseLease, archivedAt: new Date() }, "archived", "Unarchive this lease before renewing."],
    ["draft", { ...baseLease, status: "draft" }, "draft", "Finalize this lease first."],
    [
      "non-fixed",
      { ...baseLease, termType: "month_to_month", endsOn: null },
      "not_fixed",
      "Use a fixed end date before renewing.",
    ],
    ["missing end date", { ...baseLease, endsOn: null }, "missing_end_date", "Use a fixed end date before renewing."],
    [
      "month-to-month continuation",
      { ...baseLease, continueMonthToMonthAfterEnd: true },
      "month_to_month_continuation",
      "Turn off month-to-month continuation before starting a renewal.",
    ],
    [
      "missing property",
      { ...baseLease, propertyId: null },
      "missing_location",
      "A renewal requires a property and unit.",
    ],
    ["missing unit", { ...baseLease, unitId: null }, "missing_location", "A renewal requires a property and unit."],
  ] as const) {
    assert.deepEqual(getRenewalEligibility(lease), { allowed: false, reasonCode, reason }, name);
  }
});

test("renewal eligibility reports unit draft and overlap conflicts when provided", () => {
  assert.deepEqual(getRenewalEligibility(baseLease, { hasUnitDraft: true }), {
    allowed: false,
    reasonCode: "unit_draft",
    reason: "Resume or discard the unit’s unfinished lease first.",
  });
  assert.deepEqual(getRenewalEligibility(baseLease, { hasOverlap: true }), {
    allowed: false,
    reasonCode: "overlapping_lease",
    reason: "This unit already has a lease on the proposed start date.",
  });
});

test("renewal eligibility returns the active linked renewal and blocks an archived one", () => {
  assert.deepEqual(
    getRenewalEligibility({
      ...baseLease,
      renewal: { id: 5, status: "draft", leaseDraftKey: "draft-key", archivedAt: null },
    }),
    {
      allowed: true,
      linkedRenewal: { id: 5, status: "draft", leaseDraftKey: "draft-key", archivedAt: null },
    },
  );
  assert.deepEqual(
    getRenewalEligibility({
      ...baseLease,
      renewal: { id: 5, status: "active", leaseDraftKey: "draft-key", archivedAt: new Date() },
    }),
    {
      allowed: false,
      reasonCode: "linked_renewal_archived",
      reason: "Open the archived renewal and unarchive it.",
    },
  );
});
