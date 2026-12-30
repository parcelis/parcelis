import assert from "node:assert/strict";
import test from "node:test";
import { summarizePortalInvoices } from "./portal-invoice-summary.ts";

test("portal summary groups balances by due date and excludes void invoices", () => {
  const invoice = (dueOn: string, amountCents: number, balanceCents: number, status = "open") => ({
    dueOn,
    amountCents,
    balanceCents,
    status,
    timeZone: "UTC",
  });
  const totals = summarizePortalInvoices(
    [
      invoice("2026-12-01", 1000, 600),
      invoice("2026-12-15", 500, 500),
      invoice("2026-12-20", 200, 200),
      invoice("2027-01-01", 300, 300),
      invoice("2027-02-01", 400, 400),
      invoice("2026-12-01", 900, 900, "void"),
      invoice("2026-12-01", 700, 0, "paid"),
    ],
    new Date("2026-12-15T12:00:00Z"),
  );
  assert.deepEqual(totals, { invoicedCents: 3100, overdueCents: 600, dueCents: 1100, nextMonthCents: 300 });
});

test("portal summary uses the invoice organization's calendar date", () => {
  const totals = summarizePortalInvoices(
    [{ dueOn: "2027-01-01", amountCents: 100, balanceCents: 100, status: "open", timeZone: "America/Los_Angeles" }],
    new Date("2027-01-01T01:00:00Z"),
  );
  assert.equal(totals.dueCents, 0);
  assert.equal(totals.nextMonthCents, 100);
});
