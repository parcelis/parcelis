import type { BrowserContext } from "@playwright/test";
import { expect, test } from "./fixtures/authenticated";

const archivedUnit = {
  id: 12,
  name: "1A",
  unitType: "apartment",
  archivedAt: "2026-01-01T00:00:00.000Z",
  marketRateCents: 10000,
  amenities: [],
  utilities: [],
};
const property = {
  id: 2,
  name: "Archive House",
  status: "active",
  propertyType: "House",
  line1: "1 Test Street",
  city: "Test",
  region: "IL",
  postalCode: "60000",
  units: [archivedUnit],
  leases: [],
  leaseHistory: [],
  maintenanceTickets: [],
  actualUnitCount: 0,
  occupiedUnits: 0,
  unitStatuses: ["vacant"],
};
async function mockQueries(
  context: BrowserContext,
  options: { units?: (typeof archivedUnit)[]; canView?: boolean } = {},
) {
  const data = { ...property, units: options.units ?? property.units };
  await context.route("**/trpc/**", async (route) => {
    const url = new URL(route.request().url());
    const procedures = decodeURIComponent(url.pathname.split("/trpc/")[1]!).split(",");
    const results = procedures.map((procedure) => {
      let result: unknown = [];
      if (procedure === "auth.me")
        result = {
          user: { id: 7, name: "Test manager", role: "administrator" },
          permissions: Object.fromEntries(
            ["properties", "units", "leases", "maintenance", "invoices", "tenants"].map((resource) => [
              resource,
              {
                view: resource !== "units" || options.canView !== false,
                create: true,
                edit: true,
                archive: true,
                delete: true,
              },
            ]),
          ),
        };
      if (procedure === "organizations.active") result = null;
      if (procedure === "properties.byId") result = data;
      if (procedure === "properties.list") result = [data];
      if (procedure === "maintenance.byId")
        result = {
          id: 4,
          ticketNumber: 4,
          title: "Repair",
          propertyId: 2,
          property: data,
          units: [{ unit: archivedUnit }],
          status: "new",
          priority: "medium",
          openedOn: "2026-01-01T00:00:00.000Z",
          attachments: [],
          description: "Fix it",
          category: null,
        };
      return { result: { data: result } };
    });
    await route.fulfill({ json: url.searchParams.has("batch") ? results : results[0] });
  });
}

for (const mode of ["archived", "empty", "denied"] as const) {
  test(`unit list has one accurate empty state: ${mode}`, async ({ context, page }) => {
    await mockQueries(context, { ...(mode === "empty" ? { units: [] } : {}), canView: mode !== "denied" });
    await page.goto("/properties/2");
    const list = page
      .locator("section")
      .filter({ has: page.getByRole("combobox", { name: "Unit archive status" }) })
      .last();
    await expect(list.getByRole("status")).toHaveCount(1);
    await expect(list.getByRole("status")).toHaveText(
      mode === "denied"
        ? "Unavailable"
        : mode === "empty"
          ? "No units have been added."
          : "No units match these filters.",
    );
    if (mode === "archived") {
      await page.getByRole("combobox", { name: "Unit archive status" }).selectOption("archived");
      await expect(list.getByRole("status")).toHaveCount(0);
      await expect(list.getByRole("link", { name: /1A/ })).toBeVisible();
    }
  });
}

test("unarchive confirmation is named and cannot dismiss while pending", async ({ context, page }) => {
  await mockQueries(context);
  let finishRequest!: () => void;
  const pending = new Promise<void>((resolve) => {
    finishRequest = resolve;
  });
  await context.route("**/trpc/units.reactivate**", async (route) => {
    await pending;
    await route.fulfill({ json: { result: { data: { ...archivedUnit, archivedAt: null } } } });
  });
  await page.goto("/properties/2/units/12");
  await page.getByRole("button", { name: "Actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Unarchive Unit", exact: true }).click();
  const dialog = page.getByRole("alertdialog", { name: "Unarchive unit?" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Keep Archived" }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: "Actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Unarchive Unit", exact: true }).click();
  await dialog.getByRole("button", { name: "Unarchive", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Keep Archived" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  finishRequest();
  await expect(dialog).toBeHidden();
});

test("blocked unit deletion offers archive recovery", async ({ context, page }) => {
  await mockQueries(context, { units: [{ ...archivedUnit, archivedAt: "" }] });
  await context.route("**/trpc/units.delete**", async (route) => {
    await route.fulfill({
      status: 409,
      json: {
        error: {
          message: "Units with history cannot be deleted. Archive the unit to preserve its records.",
          code: -32009,
          data: { code: "CONFLICT", httpStatus: 409 },
        },
      },
    });
  });
  await page.goto("/properties/2/units/12");
  await page.getByRole("button", { name: "Actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Delete Unit", exact: true }).click();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await dialog.getByRole("button", { name: "Archive instead" }).click();
  await expect(page.getByRole("heading", { name: "Archive unit?" })).toBeVisible();
});

test("editing maintenance can reselect initially linked archived units", async ({ context, page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockQueries(context, { units: [archivedUnit, { ...archivedUnit, id: 13, name: "Unrelated" }] });
  await page.goto("/maintenance/4");
  await page.getByRole("button", { name: "Actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Edit Maintenance", exact: true }).click();
  const drawer = page.getByRole("dialog");
  await drawer.getByRole("button", { name: "Unit 1A", exact: true }).click();
  const checkbox = page.getByRole("checkbox", { name: "Unit 1A", exact: true });
  await expect(checkbox).toBeChecked();
  await checkbox.click();
  await expect(checkbox).not.toBeChecked();
  await checkbox.click();
  await expect(checkbox).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Unit Unrelated" })).toHaveCount(0);
});
