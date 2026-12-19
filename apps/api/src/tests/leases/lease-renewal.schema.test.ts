import assert from "node:assert/strict";
import test from "node:test";
import type { Lease } from "@parcelis/db";
import { getCalendarDate } from "@parcelis/jobs";
import { getRenewalDateGuidance, getRenewalEligibility } from "@parcelis/schemas";
import { requireRenewableSource } from "../../leases/lease-renewals";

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
  const archivedAt = new Date("2026-01-15T00:00:00.000Z");
  assert.deepEqual(
    getRenewalEligibility({
      ...baseLease,
      renewal: { id: 5, status: "active", leaseDraftKey: "draft-key", archivedAt },
    }),
    {
      allowed: false,
      reasonCode: "linked_renewal_archived",
      reason: "Open the archived renewal and unarchive it.",
      linkedRenewal: {
        id: 5,
        status: "active",
        leaseDraftKey: "draft-key",
        archivedAt: archivedAt.toISOString(),
      },
    },
  );
});

const dateBase = { status: "active", termType: "fixed", endsOn: new Date("2026-06-30") };

test("renewal date guidance defaults to the day after the end date and reports gaps", () => {
  const handoff = getRenewalDateGuidance({ ...dateBase, startsOn: "2026-07-01", today: "2026-06-01" });
  assert.equal(handoff.nextDay, "2026-07-01");
  assert.equal(handoff.gap, null);
  assert.equal(handoff.blockedMessage, null);
  assert.equal(handoff.backdated, false);

  const gap = getRenewalDateGuidance({ ...dateBase, startsOn: "2026-07-10", today: "2026-06-01" });
  assert.deepEqual(gap.gap, { from: "2026-07-01", to: "2026-07-09" });

  const overlap = getRenewalDateGuidance({ ...dateBase, startsOn: "2026-06-30", today: "2026-06-01" });
  assert.equal(overlap.blockedMessage, "The renewal must start after the existing lease ends.");
});

test("backdated renewals require an ended source lease in the organization calendar", () => {
  const active = getRenewalDateGuidance({
    ...dateBase,
    endsOn: new Date("2026-06-10"),
    startsOn: "2026-06-25",
    today: "2026-06-30",
  });
  assert.equal(active.backdated, true);
  assert.equal(active.backdatedAllowed, true);
  assert.equal(active.blockedMessage, null);

  const beforeEnd = getRenewalDateGuidance({
    ...dateBase,
    endsOn: null,
    startsOn: "2026-06-25",
    today: "2026-06-30",
  });
  assert.equal(beforeEnd.backdated, true);
  assert.equal(beforeEnd.backdatedAllowed, false);
  assert.equal(beforeEnd.blockedMessage, "The renewal cannot start in the past before the lease ends.");

  const ended = getRenewalDateGuidance({
    ...dateBase,
    status: "ended",
    endsOn: new Date("2026-06-10"),
    startsOn: "2026-06-25",
    today: "2026-06-30",
  });
  assert.equal(ended.backdatedAllowed, true);
  assert.equal(ended.blockedMessage, null);
});

test("backdated renewal guidance uses the organization calendar date at timezone boundaries", () => {
  const instant = new Date("2026-07-01T02:00:00.000Z");
  const source = { ...dateBase, status: "notice", endsOn: new Date("2026-06-25"), startsOn: "2026-06-30" };
  const chicago = getRenewalDateGuidance({ ...source, today: getCalendarDate(instant, "America/Chicago") });
  assert.equal(chicago.backdated, false);
  assert.equal(chicago.blockedMessage, null);

  const tokyo = getRenewalDateGuidance({ ...source, today: getCalendarDate(instant, "Asia/Tokyo") });
  assert.equal(tokyo.backdated, true);
  assert.equal(tokyo.backdatedAllowed, true);
  assert.equal(tokyo.blockedMessage, null);
});

test("server renewal source validation rejects invalid source dates", () => {
  const reversed = {
    ...baseLease,
    startsOn: new Date("2026-07-01"),
    endsOn: new Date("2026-06-30"),
  } as unknown as Lease;
  assert.throws(
    () => requireRenewableSource(reversed, new Date("2026-07-01"), "2026-06-01"),
    /source lease dates are invalid/,
  );
  const missingStart = { ...baseLease, startsOn: null } as unknown as Lease;
  assert.throws(
    () => requireRenewableSource(missingStart, new Date("2026-07-01"), "2026-06-01"),
    /source lease dates are invalid/,
  );
});

test("server renewal source validation rejects a start before the source end date", () => {
  const source = {
    ...baseLease,
    endsOn: new Date("2026-06-30"),
  } as unknown as Lease;
  assert.throws(
    () => requireRenewableSource(source, new Date("2026-06-30"), "2026-06-01"),
    /must start after the existing lease ends/,
  );
  assert.deepEqual(requireRenewableSource(source, new Date("2026-07-01"), "2026-06-01"), { propertyId: 2, unitId: 3 });
  assert.deepEqual(
    requireRenewableSource(
      { ...source, status: "ended", endsOn: new Date("2026-06-10") },
      new Date("2026-06-25"),
      "2026-06-30",
    ),
    { propertyId: 2, unitId: 3 },
  );
});
