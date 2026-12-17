import type { BrowserContext } from "@playwright/test";
import { expect, test } from "./fixtures/authenticated";

function makePermissions(overrides: Partial<Record<string, { view: boolean }>> = {}) {
  return {
    properties: { view: true },
    leases: { view: true },
    invoices: { view: true },
    units: { view: true },
    tenants: { view: true },
    ...overrides,
  };
}

async function mockTrpc(context: BrowserContext, handler: (procedure: string) => unknown) {
  await context.route("**/trpc/**", async (route) => {
    const url = new URL(route.request().url());
    const procedures = decodeURIComponent(url.pathname.split("/trpc/")[1]!).split(",");
    const results = procedures.map((procedure) => ({ result: { data: handler(procedure) } }));
    await route.fulfill({ json: url.searchParams.has("batch") ? results : results[0] });
  });
}

const tenantsFixture = [
  {
    id: 101,
    firstName: "Alice",
    lastName: "Active",
    email: "alice@example.test",
    phone: null,
    accountStatus: "active",
    insuranceStatus: "active",
    tenantStatus: "active",
    emergencyContacts: [],
    leases: [
      {
        id: 501,
        status: "active",
        unitLabel: "101",
        property: { id: 10, name: "Oak Manor" },
      },
    ],
  },
  {
    id: 102,
    firstName: "Bob",
    lastName: "Unleased",
    email: "bob@example.test",
    phone: null,
    accountStatus: "active",
    insuranceStatus: "active",
    tenantStatus: "prospect",
    emergencyContacts: [],
    leases: [],
  },
];

const tenantDetailFixture = {
  id: 101,
  firstName: "Alice",
  lastName: "Active",
  email: "alice@example.test",
  phone: null,
  imageUrl: null,
  accountStatus: "active",
  insuranceStatus: "active",
  tenantStatus: "active",
  notes: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  emergencyContacts: [],
  leases: [
    {
      id: 501,
      status: "active",
      termType: "fixed",
      startsOn: "2026-01-01T00:00:00.000Z",
      endsOn: "2026-12-31T00:00:00.000Z",
      monthlyRentCents: 180000,
      unitLabel: "101",
      property: { id: 10, name: "Oak Manor" },
      invoices: [],
      tenants: [
        { id: 101, firstName: "Alice", lastName: "Active" },
        { id: 103, firstName: "Carol", lastName: "Roommate" },
      ],
    },
    {
      id: 401,
      status: "ended",
      termType: "fixed",
      startsOn: "2024-01-01T00:00:00.000Z",
      endsOn: "2024-12-31T00:00:00.000Z",
      monthlyRentCents: 160000,
      unitLabel: "101",
      property: { id: 10, name: "Oak Manor" },
      invoices: [],
      tenants: [{ id: 101, firstName: "Alice", lastName: "Active" }],
    },
  ],
};

const leaseDetailFixture = {
  id: 501,
  leaseDraftKey: "draft-501",
  status: "active",
  termType: "fixed",
  startsOn: "2026-01-01T00:00:00.000Z",
  endsOn: "2026-12-31T00:00:00.000Z",
  monthlyRentCents: 180000,
  securityDepositCents: 180000,
  currencyCode: "USD",
  rentChargeId: null,
  rentDueDay: 1,
  billingResponsibility: "joint",
  allowPartialPayments: false,
  continueMonthToMonthAfterEnd: false,
  archivedAt: null,
  amendmentEffectiveOn: null,
  hasPendingAmendment: false,
  revision: 1,
  unitLabel: "101",
  depositTerms: [],
  invoices: [],
  renewal: null,
  renewedFrom: null,
  property: { id: 10, name: "Oak Manor" },
  unit: { id: 20, name: "101" },
  tenants: [
    { id: 101, firstName: "Alice", lastName: "Active", rentShareCents: null, depositShareCents: null },
    { id: 103, firstName: "Carol", lastName: "Roommate", rentShareCents: null, depositShareCents: null },
  ],
};

test("tenants directory links active current lease and keeps unleased text non-interactive", async ({ context, page }) => {
  await mockTrpc(context, (procedure) => {
    if (procedure === "auth.me") return { user: { id: 1, name: "Manager", role: "property_manager" }, permissions: makePermissions() };
    if (procedure === "organizations.active") return null;
    if (procedure === "tenants.list") return tenantsFixture;
    return [];
  });

  await page.goto("/tenants");
  const leaseLink = page.getByRole("link", { name: /Oak Manor/i });
  await expect(leaseLink).toHaveAttribute("href", "/leases/501");
  await expect(page.getByText("No current lease")).toBeVisible();
});

test("tenant detail links both active and ended lease history rows", async ({ context, page }) => {
  await mockTrpc(context, (procedure) => {
    if (procedure === "auth.me") return { user: { id: 1, name: "Manager", role: "property_manager" }, permissions: makePermissions() };
    if (procedure === "organizations.active") return null;
    if (procedure === "tenants.byId") return tenantDetailFixture;
    return [];
  });

  await page.goto("/tenants/101");
  await expect(page.getByRole("link", { name: "Lease #501" })).toHaveAttribute("href", "/leases/501");
  await expect(page.getByRole("link", { name: "Lease #401" })).toHaveAttribute("href", "/leases/401");
});

test("tenant detail hides lease links when leases.view is denied", async ({ context, page }) => {
  await mockTrpc(context, (procedure) => {
    if (procedure === "auth.me") {
      return {
        user: { id: 1, name: "Reader", role: "tenant_reader" },
        permissions: makePermissions({ leases: { view: false } }),
      };
    }
    if (procedure === "organizations.active") return null;
    if (procedure === "tenants.byId") return tenantDetailFixture;
    return [];
  });

  await page.goto("/tenants/101");
  await expect(page.getByText("Lease #501")).toBeVisible();
  await expect(page.getByRole("link", { name: "Lease #501" })).toHaveCount(0);
});

test("lease detail links every associated tenant directly and exposes separate preview button", async ({
  context,
  page,
}) => {
  await mockTrpc(context, (procedure) => {
    if (procedure === "auth.me") return { user: { id: 1, name: "Manager", role: "property_manager" }, permissions: makePermissions() };
    if (procedure === "organizations.active") return null;
    if (procedure === "leases.byId") return leaseDetailFixture;
    if (procedure === "tenants.byId") return tenantDetailFixture;
    return [];
  });

  await page.goto("/leases/501");
  const aliceCard = page.getByRole("article", { name: "Alice Active", exact: true });
  const carolCard = page.getByRole("article", { name: "Carol Roommate", exact: true });

  await expect(aliceCard.getByRole("link", { name: "Alice Active" })).toHaveAttribute("href", "/tenants/101");
  await expect(carolCard.getByRole("link", { name: "Carol Roommate" })).toHaveAttribute("href", "/tenants/103");
  await expect(aliceCard.getByRole("button", { name: "Preview Alice Active" })).toBeVisible();

  await aliceCard.getByRole("button", { name: "Preview Alice Active" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();

  await aliceCard.getByRole("link", { name: "Alice Active" }).click();
  await expect(page).toHaveURL(/\/tenants\/101$/);
});

test("lease detail renders non-interactive tenant names when tenants.view is denied", async ({ context, page }) => {
  await mockTrpc(context, (procedure) => {
    if (procedure === "auth.me") {
      return {
        user: { id: 1, name: "Lease Reader", role: "lease_reader" },
        permissions: makePermissions({ tenants: { view: false } }),
      };
    }
    if (procedure === "organizations.active") return null;
    if (procedure === "leases.byId") return leaseDetailFixture;
    return [];
  });

  await page.goto("/leases/501");
  const aliceCard = page.getByRole("article", { name: "Alice Active", exact: true });
  await expect(aliceCard.getByText("Alice Active")).toBeVisible();
  await expect(aliceCard.getByRole("link", { name: "Alice Active" })).toHaveCount(0);
  await expect(aliceCard.getByRole("button", { name: /Preview/ })).toHaveCount(0);
});

test("can clear a saved partial-payment preference while the organization policy is off", async ({ context, page }) => {
  const lease = { ...leaseDetailFixture, allowPartialPayments: true, organizationAllowsPartialPayments: false };
  await mockTrpc(context, (procedure) => {
    if (procedure === "auth.me") {
      return {
        user: { id: 1, name: "Manager", role: "property_manager" },
        permissions: { ...makePermissions(), leases: { view: true, edit: true } },
      };
    }
    if (procedure === "organizations.active") return null;
    if (procedure === "properties.list") return [{ ...lease.property, leases: [lease], leaseHistory: [] }];
    if (procedure === "leaseOperations.details") return lease;
    return [];
  });

  await page.goto("/leases");
  const openEditor = async () => {
    await page.getByRole("button", { name: "Open actions for lease #501" }).click();
    await page.getByRole("menuitem", { name: "Edit Lease" }).click();
  };
  const preference = page.getByRole("checkbox", { name: "Allow partial payments" });
  const save = async () => {
    const submitted = page.waitForRequest((request) => request.url().includes("/trpc/leaseOperations.edit"));
    await page.getByRole("button", { name: "Save changes" }).click();
    const payload = (await submitted).postDataJSON()["0"];
    await expect(preference).toBeHidden();
    return payload;
  };

  await openEditor();
  await expect(preference).toBeChecked();
  expect(await save()).not.toHaveProperty("allowPartialPayments");
  await openEditor();
  await preference.uncheck();
  await expect(preference).toBeDisabled();
  expect(await save()).toHaveProperty("allowPartialPayments", false);
});
