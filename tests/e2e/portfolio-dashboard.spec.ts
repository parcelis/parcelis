import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures/authenticated";

async function mockPortfolio(page: Page, overrides: Record<string, unknown> = {}, denyMaintenance = false) {
  const results: Record<string, unknown> = {
    "properties.list": [
      { id: 1, name: "Oak House", status: "leasing", actualUnitCount: 2, occupiedUnits: 1 },
      { id: 2, name: "Elm House", status: "active", actualUnitCount: 8, occupiedUnits: 2 },
      { id: 3, name: "Archived House", status: "archived", actualUnitCount: 10, occupiedUnits: 5 },
    ],
    "properties.rentRoll": {
      month: "2026-12",
      incomplete: false,
      totals: [{ currency: "USD", cents: 183_000, collectedCents: 91_500 }],
      units: { scheduled: 3, paid: 2, hasUnassignedRent: false },
    },
    "leases.renewalQueue": [{ id: 42, endsOn: "2026-12-31", property: { name: "Oak House" } }],
    "maintenance.list": [
      { id: 11, title: "Leaking tap", status: "new", createdAt: "2026-12-01", property: { name: "Oak House" } },
      {
        id: 12,
        title: "Heating service",
        status: "in_progress",
        createdAt: "2026-12-01",
        property: { name: "Elm House" },
      },
      { id: 13, title: "Door repair", status: "closed", createdAt: "2026-12-01", property: { name: "Oak House" } },
    ],
  };

  Object.assign(results, overrides);
  await page.route(/\/trpc\/[^?]+/, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const url = new URL(route.request().url());
    const procedures = decodeURIComponent(url.pathname.split("/trpc/")[1] ?? "").split(",");
    if (!procedures.some((procedure) => procedure in results || (denyMaintenance && procedure === "auth.me")))
      return route.continue();
    const batch = url.searchParams.has("batch");
    if (procedures.every((procedure) => procedure in results)) {
      const payload = procedures.map((procedure) => ({ result: { data: results[procedure] } }));
      return route.fulfill({ json: batch ? payload : payload[0] });
    }
    const response = await route.fetch({ timeout: 10_000 });
    const body = await response.json();
    const payload = procedures.map((procedure, index) => {
      if (procedure in results) return { result: { data: results[procedure] } };
      const entry = batch ? body[index] : body;
      if (denyMaintenance && procedure === "auth.me") {
        entry.result.data.permissions.maintenance.view = false;
      }
      return entry;
    });
    await route.fulfill({ response, status: 200, json: batch ? payload : payload[0] });
  });
}

test("portfolio shows weighted occupancy, current rent and actionable queue items", async ({ page }) => {
  await mockPortfolio(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "December Rent Roll" })).toBeVisible();
  await expect(page.getByText("$1,830.00")).toBeVisible();
  await expect(page.getByText("Payment recorded for 2 of 3 scheduled units")).toBeVisible();
  await expect(page.getByText("3 of 10 units occupied")).toBeVisible();
  await expect(page.getByText("30%", { exact: true })).toHaveCount(1);
  await expect(page.getByText("50% of expected rent collected", { exact: true })).toBeVisible();
  await expect(page.getByText("1 marked as leasing")).toBeVisible();
  await expect(page.getByText("Archived House")).toHaveCount(0);

  const snapshot = page.getByRole("heading", { name: "Portfolio Snapshot" });
  const queue = page.getByRole("heading", { name: "Priority Queue" });
  const rent = page.getByRole("heading", { name: "December Rent Roll" });
  const hero = page.getByRole("heading", { level: 1 });
  expect((await rent.boundingBox())!.x).toBeGreaterThan((await hero.boundingBox())!.x);
  expect((await queue.boundingBox())!.x).toBeGreaterThan((await snapshot.boundingBox())!.x);
  expect((await queue.boundingBox())!.y).toBeCloseTo((await snapshot.boundingBox())!.y, 0);

  const orders = page.getByRole("link", { name: "Open Work Orders" });
  await expect(orders).toHaveAttribute("href", /\/maintenance\?status=open$/);
  await expect(orders.locator("..").locator("..").getByText("2", { exact: true })).toBeVisible();
  const priorityItems = page.getByRole("list", { name: "Priority items" });
  await expect(priorityItems.getByRole("listitem")).toHaveCount(2);
  await expect(
    page.getByRole("heading", { name: /Leases approaching renewal|Unacknowledged maintenance/ }),
  ).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Heating service|Door repair/ })).toHaveCount(0);

  await page.unrouteAll({ behavior: "wait" });
  await page.getByRole("link", { name: /Lease #42/ }).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/leases\/42$/);
  await mockPortfolio(page);
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Priority Queue" })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  expect((await queue.boundingBox())!.y).toBeGreaterThan((await snapshot.boundingBox())!.y);
  const ticket = page.getByRole("link", { name: /Leaking tap/ });
  await expect(ticket).toBeVisible();
  await page.unrouteAll({ behavior: "wait" });
  await ticket.click();
  await expect(page).toHaveURL(/\/maintenance\/11$/);
});

test("authorized empty rent and occupancy remain distinct from restricted maintenance", async ({ page }) => {
  await mockPortfolio(
    page,
    {
      "properties.list": [],
      "properties.rentRoll": {
        month: "2026-12",
        incomplete: false,
        totals: [{ currency: "USD", cents: 0, collectedCents: 0 }],
        units: { scheduled: 0, paid: 0, hasUnassignedRent: false },
      },
      "leases.renewalQueue": [],
    },
    true,
  );
  await page.goto("/");
  await expect(page.getByText("$0.00", { exact: true })).toBeVisible();
  await expect(page.getByText("No units yet", { exact: true })).toHaveCount(1);
  await expect(page.getByText("No rent scheduled for this month.")).toBeVisible();
  await expect(page.getByText("No properties yet.", { exact: false })).toBeVisible();
  await expect(page.getByText("Requires Maintenance View.", { exact: true })).toHaveCount(1);
  await expect(page.getByRole("list", { name: "Priority items" })).toHaveCount(0);
  await expect(page.getByText("No items in your priority queue.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Open Work Orders" })).toHaveCount(0);
  await page.unrouteAll({ behavior: "wait" });
});

test("the open work orders card loads the real maintenance directory filter", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Open Work Orders" }).click();
  await expect(page).toHaveURL(/\/maintenance\?status=open$/);
  await expect(page.getByRole("heading", { name: "Maintenance dashboard" })).toBeVisible();
});

test("the rent roll links to outstanding scheduled rent for its service month", async ({ page }) => {
  await mockPortfolio(page);
  await page.goto("/");
  const link = page.getByRole("link", { name: "View outstanding invoices" });
  await expect(link).toHaveAttribute("href", /\/income\?invoiceStatus=outstanding&rentMonth=2026-12$/);
  await page.unrouteAll({ behavior: "wait" });
  await link.click();
  await expect(page.getByText("Scheduled rent for December 2026.", { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/income\?invoiceStatus=outstanding&rentMonth=2026-12$/);
});
