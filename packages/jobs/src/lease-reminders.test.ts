import assert from "node:assert/strict";
import test from "node:test";
import {
  addCalendarDays,
  isLeaseReminderEligibleNow,
  planLeaseReminders,
  subtractCalendarDays,
  syncLeaseReminders,
} from "./lease-reminders.js";

const org = {
  id: 1,
  timeZone: "America/New_York",
  leaseStartReminderDays: 7,
  leaseExpirationReminderDays: 30,
};

test("calendar date arithmetic stays exact across month boundaries", () => {
  assert.equal(subtractCalendarDays("2026-03-01", 1), "2026-02-28");
  assert.equal(addCalendarDays("2026-02-28", 1), "2026-03-01");
});

test("plans start reminder for scheduled lease in organization time zone", () => {
  const planned = planLeaseReminders(
    {
      id: 10,
      organizationId: 1,
      status: "scheduled",
      termType: "fixed",
      startsOn: new Date("2026-06-15T00:00:00.000Z"),
      endsOn: new Date("2027-06-14T00:00:00.000Z"),
      continueMonthToMonthAfterEnd: false,
      archivedAt: null,
      renewal: null,
    },
    org,
    new Date("2026-06-01T12:00:00.000Z"),
  );

  assert.deepEqual(
    planned.map((item) => item.kind),
    ["start", "expiration"],
  );
  assert.equal(planned[0]?.targetDate, "2026-06-15");
  assert.equal(planned[0]?.remindOn, "2026-06-08");
  assert.equal(planned[0]?.availableAt.toISOString(), "2026-06-08T04:00:00.000Z");
});

test("plans expiration reminder for active fixed-term lease and suppresses ineligible leases", () => {
  const activeFixed = planLeaseReminders(
    {
      id: 11,
      organizationId: 1,
      status: "active",
      termType: "fixed",
      startsOn: new Date("2025-07-01T00:00:00.000Z"),
      endsOn: new Date("2026-07-31T00:00:00.000Z"),
      continueMonthToMonthAfterEnd: false,
      archivedAt: null,
      renewal: null,
    },
    org,
    new Date("2026-06-15T12:00:00.000Z"),
  );
  assert.equal(activeFixed.length, 1);
  assert.equal(activeFixed[0]?.kind, "expiration");
  assert.equal(activeFixed[0]?.remindOn, "2026-07-01");

  const renewed = planLeaseReminders(
    {
      id: 11,
      organizationId: 1,
      status: "active",
      termType: "fixed",
      startsOn: new Date("2025-07-01T00:00:00.000Z"),
      endsOn: new Date("2026-07-31T00:00:00.000Z"),
      continueMonthToMonthAfterEnd: false,
      archivedAt: null,
      renewal: { id: 99 },
    },
    org,
    new Date("2026-06-15T12:00:00.000Z"),
  );
  assert.equal(renewed.length, 0);

  const monthToMonth = planLeaseReminders(
    {
      id: 12,
      organizationId: 1,
      status: "active",
      termType: "fixed",
      startsOn: new Date("2025-07-01T00:00:00.000Z"),
      endsOn: new Date("2026-07-31T00:00:00.000Z"),
      continueMonthToMonthAfterEnd: true,
      archivedAt: null,
      renewal: null,
    },
    org,
    new Date("2026-06-15T12:00:00.000Z"),
  );
  assert.equal(monthToMonth.length, 0);
});

test("plans and delivers expiration reminders before a short fixed-term lease activates", () => {
  const lease = {
    id: 13,
    organizationId: 1,
    status: "scheduled",
    termType: "fixed",
    startsOn: new Date("2027-01-10T00:00:00.000Z"),
    endsOn: new Date("2027-01-20T00:00:00.000Z"),
    continueMonthToMonthAfterEnd: false,
    archivedAt: null,
    renewal: null,
  };
  const planExpiration = (snapshot: typeof lease) =>
    planLeaseReminders(snapshot, org, new Date("2026-12-01T12:00:00.000Z")).find((item) => item.kind === "expiration");

  const planned = planExpiration(lease);
  assert.equal(planned?.targetDate, "2027-01-20");
  assert.equal(planned?.remindOn, "2026-12-21");
  assert.equal(isLeaseReminderEligibleNow(lease, org, planned!.payload, new Date("2026-12-21T12:00:00.000Z")), true);

  assert.equal(planExpiration({ ...lease, continueMonthToMonthAfterEnd: true }), undefined);
  assert.equal(planExpiration({ ...lease, status: "draft" }), undefined);
});

test("downtime grace window allows 1-day catchup and suppresses stale thresholds", () => {
  const payload = {
    organizationId: 1,
    leaseId: 10,
    kind: "start" as const,
    targetDate: "2026-06-15",
    remindOn: "2026-06-08",
  };
  const lease = {
    id: 10,
    organizationId: 1,
    status: "scheduled",
    termType: "fixed",
    startsOn: new Date("2026-06-15T00:00:00.000Z"),
    endsOn: new Date("2027-06-14T00:00:00.000Z"),
    continueMonthToMonthAfterEnd: false,
    archivedAt: null,
    renewal: null,
  };

  assert.equal(isLeaseReminderEligibleNow(lease, org, payload, new Date("2026-06-09T12:00:00.000Z")), true);
  assert.equal(isLeaseReminderEligibleNow(lease, org, payload, new Date("2026-06-11T12:00:00.000Z")), false);
});

test("syncLeaseReminders deletes obsolete pending reminders and creates desired ones", async () => {
  const deleted: unknown[] = [];
  const created: unknown[] = [];
  await syncLeaseReminders(
    {
      organization: { findUnique: async () => org },
      lease: {
        findFirst: async () => ({
          id: 10,
          organizationId: 1,
          status: "scheduled",
          termType: "fixed",
          startsOn: new Date("2026-06-15T00:00:00.000Z"),
          endsOn: new Date("2027-06-14T00:00:00.000Z"),
          continueMonthToMonthAfterEnd: false,
          archivedAt: null,
          renewal: null,
        }),
        findMany: async () => [],
      },
      outboxEvent: {
        deleteMany: async (args) => {
          deleted.push(args);
        },
        createMany: async (args) => {
          created.push(args);
        },
      },
    },
    { organizationId: 1, leaseId: 10, now: new Date("2026-06-01T12:00:00.000Z") },
  );

  assert.deepEqual(deleted, [
    {
      where: {
        organizationId: 1,
        eventType: "lease.remind",
        status: "pending",
        idempotencyKey: {
          startsWith: "lease:10:reminder:",
          notIn: [
            "lease:10:reminder:start:2026-06-15:2026-06-08",
            "lease:10:reminder:expiration:2027-06-14:2027-05-15",
          ],
        },
      },
    },
  ]);
  assert.deepEqual(created, [
    {
      data: [
        {
          organizationId: 1,
          eventType: "lease.remind",
          schemaVersion: 1,
          payload: { organizationId: 1, leaseId: 10, kind: "start", targetDate: "2026-06-15", remindOn: "2026-06-08" },
          idempotencyKey: "lease:10:reminder:start:2026-06-15:2026-06-08",
          availableAt: new Date("2026-06-08T04:00:00.000Z"),
        },
        {
          organizationId: 1,
          eventType: "lease.remind",
          schemaVersion: 1,
          payload: {
            organizationId: 1,
            leaseId: 10,
            kind: "expiration",
            targetDate: "2027-06-14",
            remindOn: "2027-05-15",
          },
          idempotencyKey: "lease:10:reminder:expiration:2027-06-14:2027-05-15",
          availableAt: new Date("2027-05-15T04:00:00.000Z"),
        },
      ],
      skipDuplicates: true,
    },
  ]);
});

test("syncLeaseReminders updates pending availableAt when organization timezone changes", async () => {
  const updated: Array<{ where: { idempotencyKey: string }; data: { availableAt: Date } }> = [];
  await syncLeaseReminders(
    {
      organization: {
        findUnique: async () => ({ ...org, timeZone: "America/Los_Angeles" }),
      },
      lease: {
        findFirst: async () => ({
          id: 10,
          organizationId: 1,
          status: "scheduled",
          termType: "fixed",
          startsOn: new Date("2026-06-15T00:00:00.000Z"),
          endsOn: new Date("2027-06-14T00:00:00.000Z"),
          continueMonthToMonthAfterEnd: false,
          archivedAt: null,
          renewal: null,
        }),
        findMany: async () => [],
      },
      outboxEvent: {
        deleteMany: async () => undefined,
        createMany: async () => undefined,
        updateMany: async (args) => {
          updated.push(args);
        },
      },
    },
    { organizationId: 1, leaseId: 10, now: new Date("2026-06-01T12:00:00.000Z") },
  );

  assert.equal(updated.length, 2);
  assert.deepEqual(updated[0]?.where, {
    organizationId: 1,
    eventType: "lease.remind",
    status: "pending",
    idempotencyKey: "lease:10:reminder:start:2026-06-15:2026-06-08",
    lastError: null,
  });
  assert.equal(updated[0]?.data.availableAt.toISOString(), "2026-06-08T07:00:00.000Z");
  assert.equal(updated[1]?.where.idempotencyKey, "lease:10:reminder:expiration:2027-06-14:2027-05-15");
  assert.equal(updated[1]?.data.availableAt.toISOString(), "2027-05-15T07:00:00.000Z");
});
