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

const baseInvoice = {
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
  payments: [],
};

async function mockInvoiceQueries(context: BrowserContext, invoiceOverride: Record<string, unknown> = {}) {
  await context.route("**/trpc/**", async (route) => {
    const url = new URL(route.request().url());
    const procedures = decodeURIComponent(url.pathname.split("/trpc/")[1]!).split(",");
    const results = procedures.map((procedure) => {
      let data: unknown = [];
      if (procedure === "auth.me") data = user;
      if (procedure === "organizations.active") data = null;
      if (procedure === "invoices.byId") data = { ...baseInvoice, ...invoiceOverride };
      return { result: { data } };
    });
    await route.fulfill({ json: url.searchParams.has("batch") ? results : results[0] });
  });
}

for (const width of [320, 375, 390]) {
  test(`mobile invoice header groups actions without overflow at ${width}px`, async ({ context, page }) => {
    await page.setViewportSize({ width, height: 844 });
    await mockInvoiceQueries(context, {
      payments: [
        {
          id: 1,
          tenant,
          amountCents: 12345,
          paidOn: "2020-01-02T00:00:00.000Z",
          paymentMethod: "cash",
          reversedAt: "2020-01-03T00:00:00.000Z",
        },
      ],
    });
    await page.goto("/income/invoices/901");

    const incomeLink = page.getByRole("link", { name: "Income" });
    const actionsTrigger = page.getByRole("button", { name: "Invoice actions" });
    await expect(incomeLink).toBeVisible();
    await expect(actionsTrigger).toBeVisible();
    await expect(page.getByRole("button", { name: "Preview PDF" })).toBeHidden();

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(overflow).toBe(false);

    await actionsTrigger.focus();
    await page.keyboard.press("Enter");

    await expect(page.getByRole("menuitem", { name: "Preview PDF" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Send reminder" })).toBeDisabled();
    await expect(page.getByRole("menuitem", { name: "Waive late fee" })).toBeDisabled();
    await expect(page.getByRole("menuitem", { name: "Record payment" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Add note" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Edit invoice" })).toBeVisible();
    const explanation = "Invoices with payment history cannot be deleted, even when all payments have been reversed.";
    const deleteItem = page.getByRole("menuitem", { name: "Delete" });
    await expect(deleteItem).toHaveAttribute("aria-disabled", "true");
    await expect(deleteItem).toHaveAccessibleDescription(explanation);
    await expect(page.getByRole("menu").getByText(explanation)).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(actionsTrigger).toBeFocused();
  });
}

test("mobile invoice menu hands off focus to portaled drawer and restores focus on close", async ({
  context,
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 844 });
  await mockInvoiceQueries(context);
  await page.goto("/income/invoices/901");

  const actionsTrigger = page.getByRole("button", { name: "Invoice actions" });
  await actionsTrigger.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: "Edit invoice" }).click();

  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  const box = await dialog.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.height).toBeGreaterThan(200);
  await expect(page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')))).resolves.toBe(true);

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(actionsTrigger).toBeFocused();
});

test("short mobile viewport keeps invoice actions menu scrollable", async ({ context, page }) => {
  await page.setViewportSize({ width: 667, height: 300 });
  await mockInvoiceQueries(context);
  await page.goto("/income/invoices/901");

  await page.getByRole("button", { name: "Invoice actions" }).click();
  const deleteItem = page.getByRole("menuitem", { name: "Delete" });
  const menu = page.getByRole("menu");
  await expect.poll(() => menu.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
  await deleteItem.scrollIntoViewIfNeeded();
  await expect.poll(() => menu.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await expect(deleteItem).toBeInViewport();
});

test("desktop invoice header retains individual action buttons", async ({ context, page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mockInvoiceQueries(context);
  await page.goto("/income/invoices/901");

  await expect(page.getByRole("button", { name: "Invoice actions" })).toBeHidden();
  await expect(page.getByRole("button", { name: "Preview PDF" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Send reminder" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Waive late fee" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Record payment" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Add note" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Delete" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Edit invoice" })).toBeVisible();
});

test("records a partial outside payment as a receipt", async ({ context, page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mockInvoiceQueries(context);
  await page.goto("/income/invoices/901");
  await page.getByRole("button", { name: "Record payment", exact: true }).click();
  const drawer = page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: "Record payment" }) });
  await expect(drawer.getByText("Record payments already received outside Parcelis.")).toBeVisible();
  await drawer.getByLabel(/Payment method/).selectOption("check");
  await drawer.getByLabel(/Amount/).fill("30");
  const submitted = page.waitForRequest((request) => request.url().includes("/trpc/invoices.recordPayments"));
  await drawer.getByRole("button", { name: "Record payment", exact: true }).click();
  expect((await submitted).postDataJSON()["0"]).toMatchObject({
    id: 901,
    reconcileReceipt: true,
    payments: [{ amountCents: 3000, paymentMethod: "check" }],
  });
  await expect(drawer).toBeHidden();
});

for (const fails of [true, false]) {
  test(`mobile PDF action restores focus after ${fails ? "failure" : "preview close"}`, async ({ context, page }) => {
    await page.setViewportSize({ width: 375, height: 844 });
    await mockInvoiceQueries(context);
    let finishRequest!: () => void;
    const pending = new Promise<void>((resolve) => {
      finishRequest = resolve;
    });
    await context.route("**/trpc/invoices.pdf**", async (route) => {
      await pending;
      if (fails) {
        await route.abort();
      } else {
        await route.fulfill({
          json: {
            result: {
              data: {
                fileName: "invoice.pdf",
                contentBase64: Buffer.from("%PDF-1.4\n%%EOF").toString("base64"),
              },
            },
          },
        });
      }
    });
    await page.goto("/income/invoices/901");
    const trigger = page.getByRole("button", { name: "Invoice actions" });
    await trigger.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await expect(trigger).toBeDisabled();
    finishRequest();
    if (fails) {
      await expect(page.getByText("Unable to prepare the invoice PDF. Please try again.")).toBeVisible();
    } else {
      const preview = page.getByRole("dialog", { name: "Invoice PDF preview" });
      await expect(preview).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(preview).toBeHidden();
    }
    await expect(trigger).toBeEnabled();
    await expect(trigger).toBeFocused();
  });
}

test("delete dialog retains focus during pending and error updates", async ({ context, page }) => {
  await page.setViewportSize({ width: 375, height: 844 });
  await mockInvoiceQueries(context);
  let finishRequest!: () => void;
  const pending = new Promise<void>((resolve) => {
    finishRequest = resolve;
  });
  await context.route("**/trpc/invoices.delete**", async (route) => {
    await pending;
    await route.abort();
  });
  await page.goto("/income/invoices/901");
  const trigger = page.getByRole("button", { name: "Invoice actions" });
  await trigger.click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.evaluate(() => {
    document.addEventListener("focusin", (event) => {
      if (event.target instanceof Element && !event.target.closest('[role="alertdialog"]')) {
        document.documentElement.dataset.focusEscapedDeleteDialog = "true";
      }
    });
  });
  await dialog.getByRole("button", { name: "Delete invoice", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Delete invoice", exact: true })).toBeDisabled();
  finishRequest();
  await expect(dialog.getByRole("button", { name: "Delete invoice", exact: true })).toBeEnabled();
  await expect(page.locator("html")).not.toHaveAttribute("data-focus-escaped-delete-dialog", "true");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(trigger).toBeFocused();
});
