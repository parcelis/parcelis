import { expect, test as authenticatedTest } from "./fixtures/authenticated";

const test = authenticatedTest.extend<{ canCreateInvoices: boolean; canViewTenants: boolean }>({
  canCreateInvoices: [false, { option: true }],
  canViewTenants: [true, { option: true }],
});

const invoice = {
  id: 901,
  invoiceNumber: 901,
  leaseId: 11,
  propertyId: 2,
  dueOn: "2020-01-01T00:00:00.000Z",
  paidOn: null,
  status: "overdue",
  amountCents: 12345,
  balanceCents: 12345,
  recipients: [{ tenant: { id: 12, firstName: "Former", lastName: "Recipient" } }],
};
const lease = {
  id: 11,
  unitId: 3,
  unitLabel: "101",
  status: "ended",
  archivedAt: "2025-01-01T00:00:00.000Z",
  monthlyRentCents: 100000,
  tenant: null,
  tenants: [],
  // Nested property invoices deliberately differ from the authoritative directory.
  invoices: [{ ...invoice, id: 999, invoiceNumber: 999, amountCents: 99999 }],
};

const currentLease = {
  ...lease,
  id: 12,
  status: "active",
  archivedAt: null,
  startsOn: "2026-01-01T00:00:00.000Z",
  endsOn: null,
  tenants: [{ id: 12, firstName: "Current", lastName: "Tenant" }],
  invoices: [],
};

test.beforeEach(async ({ context, page, canCreateInvoices, canViewTenants }) => {
  const response = await page.request.get("/trpc/organizations.active");
  expect(response.ok()).toBe(true);
  const organization = (await response.json()).result.data;
  await context.route("**/trpc/**", async (route) => {
    const url = new URL(route.request().url());
    const procedures = decodeURIComponent(url.pathname.split("/trpc/")[1]!).split(",");
    const inputs = JSON.parse(url.searchParams.get("input") ?? "{}");
    const results = procedures.map((procedure, index) => {
      let data: unknown = [];
      if (procedure === "auth.me")
        data = {
          user: { id: 7, name: "Test manager", role: "property_manager" },
          permissions: Object.fromEntries(
            ["properties", "leases", "invoices", "units", "tenants"].map((resource) => [
              resource,
              { view: resource !== "tenants" || canViewTenants, create: resource === "invoices" && canCreateInvoices },
            ]),
          ),
        };
      if (procedure === "organizations.active") data = { ...organization, timeZone: "UTC" };
      if (procedure === "properties.list")
        data = [
          {
            id: 2,
            name: "History House",
            units: [{ id: 3, name: "101" }],
            leases: [currentLease],
            leaseHistory: [lease, currentLease],
          },
        ];
      if (procedure === "invoices.list") {
        const tenantId = inputs[String(index)]?.tenantId;
        data =
          tenantId === 99
            ? []
            : [
                invoice,
                {
                  ...invoice,
                  id: 902,
                  invoiceNumber: 902,
                  amountCents: 6789,
                  balanceCents: 0,
                  status: "paid",
                  paidOn: "2020-01-02T00:00:00.000Z",
                  recipients: [{ tenant: { id: 55, firstName: "Different", lastName: "Recipient" } }],
                },
                { ...invoice, id: 903, invoiceNumber: 903, status: "void" },
              ];
      }
      return { result: { data } };
    });
    await route.fulfill({ json: url.searchParams.has("batch") ? results : results[0] });
  });
});

test("saved invoice directory retains history, cents, filters, and links", async ({ page }) => {
  await page.goto("/income?propertyId=2&unitId=3");
  const group = page.locator("tr").filter({ has: page.getByRole("button", { name: "Unit 101 · History House" }) });
  await expect(group).toContainText("$191.34");
  await page.getByRole("button", { name: "Unit 101 · History House" }).click();
  await expect(page.getByRole("link", { name: "INV-0000901", exact: true })).toHaveCount(1);
  await expect(
    page.locator("tr").filter({ has: page.getByRole("link", { name: "INV-0000901", exact: true }) }),
  ).toContainText("Former Recipient");
  await page.getByRole("button", { name: "Grouped By Unit" }).click();
  const rows = page.locator("tr");
  const debt = rows.filter({ has: page.getByRole("link", { name: "INV-0000901", exact: true }) });
  await expect(debt).toContainText("123.45");
  await expect(debt).toContainText("Former Recipient");
  await expect(page.getByRole("link", { name: "INV-0000999", exact: true })).toHaveCount(0);
  await expect(page.getByText("No saved invoices for this lease.", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "New Invoice" })).toHaveCount(0);
  await page.getByRole("button", { name: /^Filters/ }).click();
  await page.getByLabel("Lease history", { exact: true }).selectOption("historical");
  await page.getByLabel("Invoices", { exact: true }).selectOption("paid");
  await page.getByRole("button", { name: "Apply Filters" }).click();
  await expect(page.getByRole("link", { name: "INV-0000901", exact: true })).toHaveCount(0);
  await expect(page.getByText("Scheduled monthly rent")).toContainText("$1,000.00");
  await expect(rows.filter({ has: page.getByRole("link", { name: "INV-0000902", exact: true }) })).toContainText(
    "67.89",
  );
  await page.getByRole("button", { name: /^Filters/ }).click();
  await page.getByLabel("Invoices", { exact: true }).selectOption("void");
  await page.getByRole("button", { name: "Apply Filters" }).click();
  await expect(rows.filter({ has: page.getByRole("link", { name: "INV-0000903", exact: true }) })).toContainText(
    "Void",
  );
  await page.getByRole("button", { name: /^Filters/ }).click();
  await page.getByRole("button", { name: "Clear Filters" }).click();
  await expect(page.getByRole("link", { name: "INV-0000901", exact: true })).toHaveAttribute(
    "href",
    /income\/invoices\/901/,
  );
});

test("recipient filter retains a former co-tenant's invoice without current lease membership", async ({ page }) => {
  await page.goto("/income?tenantId=12");
  await page.getByRole("button", { name: "Grouped By Unit" }).click();
  await expect(page.getByRole("link", { name: "INV-0000901", exact: true })).toBeVisible();
  await expect(page.getByText("No saved invoices for this lease.", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "INV-0000901", exact: true })).toHaveCount(1);
  await page.goto("/income?tenantId=99");
  await expect(page.getByRole("link", { name: "INV-0000901", exact: true })).toHaveCount(0);
  await expect(page.getByText("No saved invoices or leases match these filters.")).toBeVisible();
});

test("search matches saved recipients and preserves property, unit, status, and current-tenant matches", async ({
  page,
}) => {
  await page.goto("/income");
  await page.getByRole("button", { name: "Grouped By Unit" }).click();
  const search = page.getByPlaceholder("Search property, unit, status");
  for (const value of ["RECIPIENT", "former recipient", "History House", "101", "ended"]) {
    await search.fill(value);
    await expect(page.getByRole("link", { name: "INV-0000901", exact: true })).toBeVisible();
    if (value === "RECIPIENT") await expect(page.getByRole("link", { name: "INV-0000902", exact: true })).toBeVisible();
    if (value === "former recipient")
      await expect(page.getByRole("link", { name: "INV-0000902", exact: true })).toHaveCount(0);
  }
  await search.fill("Current Tenant");
  await expect(page.getByText("No saved invoices for this lease.", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "INV-0000901", exact: true })).toHaveCount(0);
});

test.describe("without tenant-view permission", () => {
  test.use({ canViewTenants: false });

  test("invoice rows redact cached recipient names and do not search them", async ({ page }) => {
    await page.goto("/income?tenantId=12");
    await page.getByRole("button", { name: "Unit 101 · History House" }).click();
    const row = page.locator("tr").filter({ has: page.getByRole("link", { name: "INV-0000901", exact: true }) });
    await expect(row).toContainText("Unavailable");
    await expect(page.getByText("Former Recipient", { exact: false })).toHaveCount(0);
    await expect(page.getByText("Current Tenant", { exact: false })).toHaveCount(0);
    await page.getByRole("button", { name: "Grouped By Unit" }).click();
    await expect(row).toContainText("Unavailable");
    await expect(row).toContainText("123.45");
    await expect(page.getByText("Former Recipient", { exact: false })).toHaveCount(0);
    await expect(page.getByText("Current Tenant", { exact: false })).toHaveCount(0);
    for (const name of ["Former Recipient", "Current Tenant"]) {
      await page.getByPlaceholder("Search property, unit, status").fill(name);
      await expect(page.getByText("No income records match your search.")).toBeVisible();
      await expect(page.getByRole("link", { name: "INV-0000901", exact: true })).toHaveCount(0);
    }
  });
});

test.describe("manual invoice creation", () => {
  test.use({ canCreateInvoices: true });

  test("archived leases remain in the directory and are excluded from the create drawer", async ({ page }) => {
    await page.goto("/income");
    await page.getByRole("button", { name: "Unit 101 · History House" }).click();
    await expect(page.getByRole("link", { name: "INV-0000901", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "New Invoice" }).click();
    const drawer = page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: "New invoice" }) });
    await drawer.getByLabel(/^Property \*/).selectOption("2");
    await drawer.getByLabel(/^Unit \*/).selectOption("3");
    const leaseSelect = drawer.getByLabel(/^Term \/ lease \*/);
    await expect(leaseSelect.locator("option[value='11']")).toHaveCount(0);
    await expect(leaseSelect.locator("option[value='12']")).toHaveCount(1);
    await leaseSelect.selectOption("12");
    await drawer.getByRole("button", { name: "Add item" }).click();
    await page.getByRole("menuitem", { name: /Custom item/ }).click();
    await drawer.getByLabel("Custom invoice item 1").fill("Rent");
    await drawer.getByLabel("Invoice item rate 1").fill("100");
    await drawer.getByLabel("Already paid outside Parcelis").fill("30");
    const submitted = page.waitForRequest((request) => request.url().includes("/trpc/invoices.createManual"));
    await drawer.getByRole("button", { name: "Create invoice" }).click();
    expect((await submitted).postDataJSON()["0"]).toMatchObject({ paidCents: 3000, reconcileReceipt: true });
    await expect(drawer).toBeHidden();
  });
});
