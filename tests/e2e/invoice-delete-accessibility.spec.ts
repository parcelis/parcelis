import type { BrowserContext } from "@playwright/test";
import { expect, test } from "./fixtures/authenticated";

const user = {
  user: { id: 7, name: "Test manager", role: "property_manager" },
  permissions: Object.fromEntries(
    ["properties", "leases", "invoices", "units", "tenants"].map((resource) => [resource, { view: true }]),
  ),
};
const tenant = {
  id: 12,
  firstName: "Balance",
  lastName: "Tenant",
  email: "balance@example.test",
  accountStatus: "active",
  insuranceStatus: "active",
  tenantStatus: "active",
  emergencyContacts: [],
  leases: [],
};
const invoice = {
  id: 901,
  invoiceNumber: 901,
  amountCents: 12345,
  balanceCents: 12345,
  dueOn: "2020-01-01T00:00:00.000Z",
  periodStartsOn: "2020-01-01T00:00:00.000Z",
  periodEndsOn: "2020-01-31T00:00:00.000Z",
  createdAt: "2020-01-01T00:00:00.000Z",
  status: "overdue",
  paidOn: null,
  paidByTenantId: null,
  paymentMethod: null,
  items: [],
  property: { id: 2, name: "History House" },
  tenant,
  recipients: [{ tenant }],
  lease: { unitLabel: "101", startsOn: "2020-01-01T00:00:00.000Z", endsOn: null },
};

async function mockQueries(context: BrowserContext, resultFor: (procedure: string) => unknown | Promise<unknown>) {
  await context.route("**/trpc/**", async (route) => {
    const url = new URL(route.request().url());
    const procedures = decodeURIComponent(url.pathname.split("/trpc/")[1]!).split(",");
    const results = await Promise.all(procedures.map(resultFor));
    await route.fulfill({ json: url.searchParams.has("batch") ? results : results[0] });
  });
}

const explanation = "Invoices with payment history cannot be deleted, even when all payments have been reversed.";

async function mockInvoicePayment(context: BrowserContext, reversedAt: string | null) {
  await mockQueries(context, (procedure) => {
    let data: unknown = [];
    if (procedure === "auth.me") data = user;
    if (procedure === "organizations.active") data = null;
    if (procedure === "invoices.byId")
      data = {
        ...invoice,
        payments: [
          {
            id: 1,
            tenant,
            amountCents: 12345,
            paidOn: "2020-01-02T00:00:00.000Z",
            paymentMethod: "cash",
            reversedAt,
          },
        ],
      };
    return { result: { data } };
  });
}

for (const reversedAt of [null, "2020-01-03T00:00:00.000Z"]) {
  test(`Delete menu item shows a tooltip with ${reversedAt ? "reversed" : "recorded"} payments`, async ({
    context,
    page,
  }) => {
    await mockInvoicePayment(context, reversedAt);
    await page.emulateMedia({ colorScheme: reversedAt ? "dark" : "light" });
    await page.goto("/income/invoices/901");
    await page.getByRole("button", { name: "Invoice actions" }).click();
    const menu = page.getByRole("menu");
    const deleteItem = menu.getByRole("menuitem", { name: "Delete", exact: true });
    const tooltip = page.getByRole("tooltip");
    await expect(deleteItem).toBeDisabled();
    await expect(deleteItem).toHaveAccessibleDescription(explanation);
    await expect(page.getByText(explanation, { exact: true }).filter({ visible: true })).toHaveCount(0);

    await deleteItem.hover();
    await expect(tooltip).toHaveText(explanation);
    await expect(tooltip).toBeInViewport();
    if (reversedAt) {
      await expect(tooltip).toHaveCSS("background-color", "rgb(16, 28, 41)");
      await expect(tooltip).toHaveCSS("color", "rgb(247, 248, 246)");
      await expect(tooltip.locator("svg")).toHaveCSS("fill", "rgb(16, 28, 41)");
    }
    await menu.getByRole("menuitem", { name: "Add note" }).focus();
    await expect(tooltip).toBeHidden();

    await page.keyboard.press("End");
    await expect(deleteItem).toBeFocused();
    await expect(tooltip).toHaveText(explanation);
    await expect(deleteItem).toHaveAccessibleDescription(explanation);
    await deleteItem.press("Enter");
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
  });
}

test.describe("touch invoice actions", () => {
  test.use({ hasTouch: true, viewport: { width: 375, height: 844 } });

  test("tapping disabled Delete shows its tooltip without closing the menu", async ({ context, page }) => {
    await mockInvoicePayment(context, "2020-01-03T00:00:00.000Z");
    await page.goto("/income/invoices/901");
    await page.getByRole("button", { name: "Invoice actions" }).tap();
    const menu = page.getByRole("menu");
    const deleteItem = menu.getByRole("menuitem", { name: "Delete" });
    await expect(deleteItem).toBeDisabled();
    await expect(deleteItem).toHaveAccessibleDescription(explanation);
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await deleteItem.tap({ force: true });
    await expect(page.getByRole("tooltip")).toHaveText(explanation);
    await expect(menu).toBeVisible();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
  });
});
