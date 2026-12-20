import type { BrowserContext } from "@playwright/test";
import { expect, test } from "./fixtures/authenticated";

const user = {
  user: { id: 7, name: "Test manager", role: "property_manager" },
  permissions: {
    ...Object.fromEntries(
      ["properties", "leases", "invoices", "units", "tenants"].map((resource) => [resource, { view: true }]),
    ),
    invoice_notes: { view: true, create: true },
  },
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

const railInvoices = [
  baseInvoice,
  { ...baseInvoice, id: 902, invoiceNumber: 902 },
  { ...baseInvoice, id: 903, invoiceNumber: 903, lease: { ...baseInvoice.lease, unitLabel: "305" } },
  { ...baseInvoice, id: 904, invoiceNumber: 904, property: { id: 3, name: "Waterfront Apartments" } },
];

async function mockInvoiceQueries(
  context: BrowserContext,
  invoiceOverride: Record<string, unknown> = {},
  invoiceList: (typeof baseInvoice)[] = [],
) {
  await context.route("**/trpc/**", async (route) => {
    const url = new URL(route.request().url());
    const procedures = decodeURIComponent(url.pathname.split("/trpc/")[1]!).split(",");
    const results = procedures.map((procedure) => {
      let data: unknown = [];
      if (procedure === "auth.me") data = user;
      if (procedure === "organizations.active") data = null;
      if (procedure === "invoices.byId") data = { ...baseInvoice, ...invoiceOverride };
      if (procedure === "invoices.list") data = invoiceList;
      return { result: { data } };
    });
    await route.fulfill({ json: url.searchParams.has("batch") ? results : results[0] });
  });
}

test("invoice rail groups invoices under their property and unit", async ({ context, page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mockInvoiceQueries(context, {}, railInvoices);
  await page.goto("/income/invoices/901");

  const rail = page.getByRole("complementary", { name: "Properties" });
  const property = rail.getByRole("group", { name: "History House" });
  const toggle = property.getByRole("button", { name: "Toggle History House invoices" });
  const unit = property.getByRole("group", { name: "Unit 101" });
  const otherPropertyUnit = rail
    .getByRole("group", { name: "Waterfront Apartments" })
    .getByRole("group", { name: "Unit 101" });
  const currentInvoice = unit.getByRole("link", { name: "INV-0000901" });
  const otherInvoice = unit.getByRole("link", { name: "INV-0000902" });
  await expect(rail).toHaveCSS("width", "272px");
  await expect(property.getByRole("link", { name: "History House" })).toHaveAttribute("href", "/properties/2");
  await expect(unit.getByRole("link")).toHaveCount(2);
  await expect(property.getByRole("group", { name: "Unit 305" }).getByRole("link")).toHaveText("INV-0000903");
  await expect(otherPropertyUnit.getByRole("link")).toHaveText("INV-0000904");
  await expect(currentInvoice).toHaveAttribute("aria-current", "page");
  await expect(otherInvoice).not.toHaveAttribute("aria-current", "page");
  await expect(otherInvoice).toHaveAttribute("href", "/income/invoices/902");

  await toggle.focus();
  await toggle.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(unit).toBeHidden();
  await expect(otherPropertyUnit).toBeVisible();
  await toggle.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(currentInvoice).toBeVisible();

  await page.evaluate(() => window.scrollTo(0, 200));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await expect
    .poll(() =>
      rail.getByText("Properties").evaluate((title) => {
        const { left, top, height } = title.getBoundingClientRect();
        return title.contains(document.elementFromPoint(left + 16, top + height / 2));
      }),
    )
    .toBe(true);

  await page.setViewportSize({ width: 1279, height: 800 });
  await expect(rail).toHaveCSS("width", "240px");

  await page.setViewportSize({ width: 320, height: 844 });
  await expect(currentInvoice).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test("invoice rail searches by property, unit, and invoice number", async ({ context, page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await mockInvoiceQueries(context, {}, railInvoices);
  await page.goto("/income/invoices/901");

  const rail = page.getByRole("complementary", { name: "Properties" });
  const search = rail.getByRole("searchbox", { name: "Search properties, units, or invoices" });
  const historyHouse = rail.getByRole("group", { name: "History House" });
  const waterfront = rail.getByRole("group", { name: "Waterfront Apartments" });
  const historyToggle = historyHouse.getByRole("button", { name: "Toggle History House invoices" });
  await historyToggle.click();
  await expect(historyToggle).toHaveAttribute("aria-expanded", "false");

  await search.fill("  HISTORY  ");
  await expect(historyHouse.getByRole("link", { name: /^INV-/ })).toHaveCount(3);
  await expect(waterfront).toBeHidden();

  await search.fill("101");
  await expect(historyHouse.getByRole("group", { name: "Unit 101" })).toBeVisible();
  await expect(waterfront.getByRole("group", { name: "Unit 101" })).toBeVisible();
  await expect(historyHouse.getByRole("group", { name: "Unit 305" })).toBeHidden();

  await search.fill("inv-903");
  const unit = historyHouse.getByRole("group", { name: "Unit 305" });
  await expect(unit.getByRole("link")).toHaveText("INV-0000903");
  await expect(rail.getByRole("link", { name: /^INV-/ })).toHaveCount(1);

  await search.fill("no such invoice");
  await expect(rail.getByRole("status")).toHaveText("No matching invoices.");
  await rail.getByRole("button", { name: "Clear invoice search" }).press("Enter");
  await expect(search).toHaveValue("");
  await expect(search).toBeFocused();
  await expect(historyToggle).toHaveAttribute("aria-expanded", "false");
  await expect(waterfront.getByRole("group", { name: "Unit 101" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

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
    await expect(page.getByRole("button", { name: "Preview PDF" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Edit Invoice" })).toBeHidden();

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(overflow).toBe(false);

    await actionsTrigger.focus();
    await page.keyboard.press("Enter");

    await expect(page.getByRole("menuitem", { name: "Preview PDF" })).toHaveCount(0);
    await expect(page.getByRole("menuitem", { name: "Send reminder" })).toBeDisabled();
    await expect(page.getByRole("menuitem", { name: "Waive late fee" })).toBeDisabled();
    await expect(page.getByRole("menuitem", { name: "Record payment" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Add note" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Edit Invoice" })).toBeVisible();
    const explanation = "Invoices with payment history cannot be deleted, even when all payments have been reversed.";
    const deleteItem = page.getByRole("menuitem", { name: "Delete" });
    await expect(deleteItem).toHaveAttribute("aria-disabled", "true");
    await expect(deleteItem).toHaveAccessibleDescription(explanation);
    await expect(page.getByText(explanation, { exact: true }).filter({ visible: true })).toHaveCount(0);

    await page.keyboard.press("End");
    await expect(deleteItem).toBeFocused();
    await expect(page.getByRole("tooltip")).toHaveText(explanation);
    await page.keyboard.press("ArrowUp");
    await expect(page.getByRole("tooltip")).toBeHidden();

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
  await page.getByRole("menuitem", { name: "Edit Invoice" }).click();

  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  const box = await dialog.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.height).toBeGreaterThan(200);
  await expect
    .poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]'))))
    .toBe(true);

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(actionsTrigger).toBeFocused();
});

test("short mobile viewport keeps invoice actions menu scrollable", async ({ context, page }) => {
  await page.setViewportSize({ width: 667, height: 240 });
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

test("desktop invoice header groups Edit Invoice, Preview PDF, and Actions", async ({ context, page }) => {
  await page.setViewportSize({ width: 768, height: 800 });
  await mockInvoiceQueries(context);
  await page.goto("/income/invoices/901");

  const group = page.getByRole("group", { name: "Invoice header actions" });
  const editButton = group.getByRole("button", { name: "Edit Invoice" });
  const pdfButton = group.getByRole("button", { name: "Preview PDF" });
  const actionsTrigger = group.getByRole("button", { name: "Invoice actions" });
  await expect(group.getByRole("button")).toHaveCount(3);
  for (const button of [editButton, pdfButton, actionsTrigger]) {
    await expect(button).toHaveCSS("height", "40px");
    await expect(button).toHaveCSS("min-width", "160px");
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(768);

  await actionsTrigger.click();
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem", { name: "Edit Invoice" })).toBeHidden();
  await expect(menu.getByRole("menuitem", { name: "Preview PDF" })).toHaveCount(0);
  await expect(menu.getByRole("menuitem", { name: "Send reminder" })).toBeDisabled();
  await expect(menu.getByRole("menuitem", { name: "Waive late fee" })).toBeDisabled();
  await expect(menu.getByRole("menuitem", { name: "Record payment" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Add note" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Delete" })).toBeVisible();
  await page.keyboard.press("Escape");

  await editButton.click();
  const dialog = page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: "Edit invoice" }) });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(editButton).toBeFocused();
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
    const trigger = page.getByRole("button", { name: "Preview PDF" });
    if (fails) {
      await trigger.press("Enter");
    } else {
      // Reproduce Safari pointer activation without native button focus.
      await trigger.evaluate((button) => button.addEventListener("mousedown", (event) => event.preventDefault()));
      await trigger.click();
    }
    await expect(page.getByRole("button", { name: "Preparing PDF" })).toBeDisabled();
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

test("delayed PDF response does not steal focus from Add note drawer", async ({ context, page }) => {
  await page.setViewportSize({ width: 375, height: 844 });
  await mockInvoiceQueries(context);
  let finishRequest!: () => void;
  const pending = new Promise<void>((resolve) => {
    finishRequest = resolve;
  });
  await context.route("**/trpc/invoices.pdf**", async (route) => {
    await pending;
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
  });

  await page.goto("/income/invoices/901");
  await page.getByRole("button", { name: "Preview PDF" }).click();
  await expect(page.getByRole("button", { name: "Preparing PDF" })).toBeDisabled();

  await page.getByRole("button", { name: "Invoice actions" }).click();
  await page.getByRole("menuitem", { name: "Add note" }).click();
  const notesDialog = page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: "Notes" }) });
  const noteInput = notesDialog.getByLabel("New note");
  await expect(notesDialog).toBeVisible();
  await noteInput.fill("Keep editing this note.");
  await expect(noteInput).toBeFocused();

  finishRequest();
  await expect(page.getByRole("button", { name: "Preview PDF" })).toBeEnabled();
  await expect(page.getByRole("dialog", { name: "Invoice PDF preview" })).toHaveCount(0);
  await expect(notesDialog).toBeVisible();
  await expect(noteInput).toHaveValue("Keep editing this note.");
  await expect(noteInput).toBeFocused();
});

test("preview requests a fresh PDF after editing while an earlier request was pending", async ({ context, page }) => {
  await page.setViewportSize({ width: 1024, height: 800 });
  await mockInvoiceQueries(context);
  let finishRequest!: () => void;
  const pending = new Promise<void>((resolve) => {
    finishRequest = resolve;
  });
  let pdfRequests = 0;
  await context.route("**/trpc/invoices.pdf**", async (route) => {
    const requestNumber = ++pdfRequests;
    if (requestNumber === 1) await pending;
    await route.fulfill({
      json: {
        result: {
          data: {
            fileName: `invoice-${requestNumber}.pdf`,
            contentBase64: Buffer.from("%PDF-1.4\n%%EOF").toString("base64"),
          },
        },
      },
    });
  });

  await page.goto("/income/invoices/901");
  const trigger = page.getByRole("button", { name: "Preview PDF" });
  const preview = page.getByRole("dialog", { name: "Invoice PDF preview" });
  await trigger.click();
  await expect(page.getByRole("button", { name: "Preparing PDF" })).toBeDisabled();
  await page.getByRole("button", { name: "Edit Invoice" }).click();
  const edit = page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: "Edit invoice" }) });
  const item = edit.getByRole("textbox", { name: "Item", exact: true });
  const rate = edit.getByRole("spinbutton", { name: "Rate" });
  await item.fill("Updated rent");
  await rate.fill("125");
  // The drawer is still open even when its last focused field loses focus.
  await rate.evaluate((input) => input.blur());
  await expect.poll(() => page.evaluate(() => document.activeElement === document.body)).toBe(true);
  finishRequest();
  await expect(trigger).toBeEnabled();
  await expect(preview).toBeHidden();
  await expect(edit).toBeVisible();
  await edit.getByRole("button", { name: "Save changes" }).click();
  await expect(edit).toBeHidden();
  await trigger.click();
  await expect(preview).toBeVisible();
  expect(pdfRequests).toBe(2);
});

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
