import assert from "node:assert/strict";
import test from "node:test";
import { formatClockInTimeZone, formatDateTimeInTimeZone } from "./date.ts";

test("note timestamps use the organization timezone and daylight saving time", () => {
  const winter = new Date("2026-01-15T12:30:00Z");
  const summer = new Date("2026-07-15T12:30:00Z");
  assert.match(formatDateTimeInTimeZone(winter, "America/Chicago"), /6:30 AM CST/);
  assert.match(formatDateTimeInTimeZone(summer, "America/Chicago"), /7:30 AM CDT/);
  assert.match(formatDateTimeInTimeZone(winter, "UTC"), /12:30 PM UTC/);
  assert.match(formatDateTimeInTimeZone("2026-01-01T00:30:00Z", "America/Los_Angeles"), /Dec 31, 2025/);
});

test("portal clock shows the current date and time in the organization timezone", () => {
  const instant = new Date("2026-01-15T12:30:45Z");
  assert.match(formatClockInTimeZone(instant, "America/Chicago"), /Jan 15, 2026, 6:30:45 AM CST/);
  assert.match(formatClockInTimeZone(instant, "UTC"), /Jan 15, 2026, 12:30:45 PM UTC/);
});
