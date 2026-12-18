import type { BrowserContext } from "@playwright/test";
import { expect, test } from "./fixtures/authenticated";

function makePermissions(tenantEdit = true) {
  return {
    properties: { view: true },
    leases: { view: true },
    invoices: { view: true },
    units: { view: true },
    tenants: { view: true, edit: tenantEdit, create: true },
  };
}

function makeTenant(overrides: Record<string, unknown> = {}) {
  return {
    id: 101,
    firstName: "Alice",
    lastName: "Tenant",
    email: "alice@example.test",
    phone: "555-0101",
    imageUrl: null,
    accountStatus: "activated",
    insuranceStatus: "active",
    tenantStatus: "active",
    archivedAt: null,
    notes: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    rentAgain: null,
    rentAgainReason: null,
    rentAgainChangedAt: null,
    rentAgainChangedById: null,
    rentAgainChangedByName: null,
    emergencyContacts: [],
    leases: [],
    ...overrides,
  };
}

async function mockTenantApis(
  context: BrowserContext,
  options: {
    tenantEdit?: boolean;
    initialTenant: Record<string, unknown>;
    failUpdate?: boolean;
  },
) {
  let currentTenant = { ...options.initialTenant };
  const updateInputs: Array<Record<string, unknown>> = [];

  await context.route("**/trpc/**", async (route) => {
    const url = new URL(route.request().url());
    const procedures = decodeURIComponent(url.pathname.split("/trpc/")[1]!).split(",");
    const isMutation = route.request().method() === "POST";

    if (isMutation && procedures.includes("tenants.update")) {
      const body = route.request().postDataJSON() as Record<string, unknown> | Record<string, unknown>[];
      const rawInput = (
        Array.isArray(body) ? body[0] : ((body["0"] as Record<string, unknown> | undefined) ?? body)
      ) as Record<string, unknown>;
      const input = (rawInput?.json as Record<string, unknown> | undefined) ?? rawInput;
      updateInputs.push(input);

      if (options.failUpdate) {
        const errorPayload = {
          error: {
            message: "Unable to save tenant assessment.",
            code: -32603,
            data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500, path: "tenants.update" },
          },
        };
        await route.fulfill({
          status: 500,
          json: url.searchParams.has("batch") ? [errorPayload] : errorPayload,
        });
        return;
      }

      currentTenant = {
        ...currentTenant,
        firstName: input.firstName ?? currentTenant.firstName,
        lastName: input.lastName ?? currentTenant.lastName,
        email: input.email ?? currentTenant.email,
        phone: input.phone ?? currentTenant.phone,
        accountStatus: input.accountStatus ?? currentTenant.accountStatus,
        insuranceStatus: input.insuranceStatus ?? currentTenant.insuranceStatus,
        rentAgain: input.rentAgain !== undefined ? input.rentAgain : currentTenant.rentAgain,
        rentAgainReason:
          input.rentAgain !== undefined ? (input.rentAgainReason ?? null) : currentTenant.rentAgainReason,
        rentAgainChangedAt:
          input.rentAgain !== undefined ? "2026-12-10T12:00:00.000Z" : currentTenant.rentAgainChangedAt,
        rentAgainChangedById: input.rentAgain !== undefined ? 1 : currentTenant.rentAgainChangedById,
        rentAgainChangedByName: input.rentAgain !== undefined ? "Manager User" : currentTenant.rentAgainChangedByName,
      };
      const result = { result: { data: currentTenant } };
      await route.fulfill({ json: url.searchParams.has("batch") ? [result] : result });
      return;
    }

    const results = procedures.map((procedure) => {
      if (procedure === "auth.me") {
        return {
          result: {
            data: {
              user: { id: 1, name: "Manager User", role: "property_manager" },
              permissions: makePermissions(options.tenantEdit ?? true),
            },
          },
        };
      }
      if (procedure === "organizations.active") {
        return { result: { data: null } };
      }
      if (procedure === "tenants.list") return { result: { data: [currentTenant] } };
      if (procedure === "tenants.byId") {
        return { result: { data: currentTenant } };
      }
      return { result: { data: [] } };
    });

    await route.fulfill({ json: url.searchParams.has("batch") ? results : results[0] });
  });

  return {
    updateInputs,
    changeAssessment: () => {
      currentTenant = {
        ...currentTenant,
        rentAgain: "NO",
        rentAgainReason: "Changed by another staff member",
        rentAgainChangedByName: "Other staff",
        rentAgainChangedAt: "2026-12-12T00:00:00.000Z",
      };
    },
    currentTenant: () => currentTenant,
  };
}

test("unset tenant shows Not assessed, leaves the select unset, and requires reason for Review", async ({
  context,
  page,
}) => {
  const { updateInputs } = await mockTenantApis(context, {
    initialTenant: makeTenant(),
  });

  await page.goto("/tenants/101");
  await expect(page.getByText("Eligible to re-rent")).toBeVisible();
  await expect(page.getByText("Not assessed")).toBeVisible();

  await page.getByRole("button", { name: "Edit Tenant" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  const assessmentSelect = dialog.getByRole("combobox", { name: "Eligible to re-rent" });
  await expect(assessmentSelect).toHaveValue("");
  await expect(assessmentSelect.getByRole("option", { name: "Not assessed" })).toBeDisabled();

  await dialog.getByRole("combobox", { name: "Eligible to re-rent" }).selectOption("REVIEW");
  await dialog.getByRole("button", { name: "Next" }).click();
  await expect(dialog.getByText("A reason is required when the re-rental status is REVIEW.")).toBeVisible();

  await dialog.getByRole("combobox", { name: "Eligible to re-rent" }).selectOption("YES");
  await expect(dialog.getByText("A reason is required when the re-rental status is REVIEW.")).toHaveCount(0);

  await dialog.getByRole("combobox", { name: "Eligible to re-rent" }).selectOption("REVIEW");
  await dialog.getByLabel(/Re-rental Reason/).fill("Verify ledger balance before re-renting");
  await dialog.getByRole("button", { name: "Next" }).click();
  await dialog.getByRole("button", { name: "Save" }).click();

  await expect(dialog).toHaveCount(0);
  expect(updateInputs).toHaveLength(1);
  expect(updateInputs[0]).toMatchObject({
    rentAgain: "REVIEW",
    rentAgainReason: "Verify ledger balance before re-renting",
  });
  const contactCard = page
    .locator("div, section")
    .filter({ hasText: /^Contact Information/ })
    .first();
  await expect(contactCard.getByText("Review", { exact: true })).toBeVisible();
  await expect(contactCard.getByText("Verify ledger balance before re-renting")).toBeVisible();
  await expect(contactCard.getByText(/Updated .* by Manager User/)).toBeVisible();
});

test("failed save keeps drawer open and preserves re-rental input", async ({ context, page }) => {
  await mockTenantApis(context, {
    initialTenant: makeTenant(),
    failUpdate: true,
  });

  await page.goto("/tenants/101");
  await expect(page.getByText("Eligible to re-rent")).toBeVisible();
  await page.getByRole("button", { name: "Edit Tenant" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("combobox", { name: "Eligible to re-rent" }).selectOption("NO");
  await dialog.getByLabel(/Re-rental Reason/).fill("Unpaid damages");
  await dialog.getByRole("button", { name: "Next" }).click();
  await dialog.getByRole("button", { name: "Save" }).click();

  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("Unable to save changes. Please try again.")).toBeVisible();
  await dialog.getByRole("button", { name: "Tenant Details" }).click();
  await expect(dialog.getByRole("combobox", { name: "Eligible to re-rent" })).toHaveValue("NO");
  await expect(dialog.getByLabel(/Re-rental Reason/)).toHaveValue("Unpaid damages");
});

test("read-only staff can view assessment without edit controls", async ({ context, page }) => {
  await mockTenantApis(context, {
    tenantEdit: false,
    initialTenant: makeTenant({
      rentAgain: "YES",
      rentAgainReason: "Always paid on time",
      rentAgainChangedAt: "2026-12-01T00:00:00.000Z",
      rentAgainChangedById: 2,
      rentAgainChangedByName: "Admin User",
    }),
  });

  await page.goto("/tenants/101");
  await expect(page.getByText("Yes", { exact: true })).toBeVisible();
  await expect(page.getByText("Always paid on time")).toBeVisible();
  await expect(page.getByText(/Updated .* by Admin User/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Edit Tenant" })).toHaveCount(0);
});

for (const path of ["/tenants", "/tenants/101"]) {
  test(`unrelated edits preserve a newer assessment from another staff member at ${path}`, async ({
    context,
    page,
  }) => {
    const state = await mockTenantApis(context, {
      initialTenant: makeTenant({ rentAgain: "YES", rentAgainReason: "Original assessment" }),
    });
    await page.goto(path);
    if (path === "/tenants") {
      await page.getByRole("button", { name: "Open actions for Alice Tenant" }).click();
      await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    } else await page.getByRole("button", { name: "Edit Tenant" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("combobox", { name: "Eligible to re-rent" })).toHaveValue("YES");
    state.changeAssessment();
    await dialog.getByLabel("Phone", { exact: true }).fill("555-0199");
    await dialog.getByRole("button", { name: "Next" }).click();
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(state.updateInputs).toHaveLength(1);
    expect(state.updateInputs[0]).not.toHaveProperty("rentAgain");
    expect(state.updateInputs[0]).not.toHaveProperty("rentAgainReason");
    expect(state.currentTenant()).toMatchObject({
      rentAgain: "NO",
      rentAgainReason: "Changed by another staff member",
      rentAgainChangedByName: "Other staff",
    });
  });
}

test("tenant list hides Edit from read-only staff while allowing creation", async ({ context, page }) => {
  await mockTenantApis(context, { initialTenant: makeTenant(), tenantEdit: false });
  await page.goto("/tenants");
  await page.getByRole("button", { name: "Open actions for Alice Tenant" }).click();
  await expect(page.getByRole("menuitem", { name: "Edit", exact: true })).toHaveCount(0);
  await expect(page.getByRole("menuitem", { name: "View", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Tenant", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Add Tenant", exact: true })).toBeVisible();
});

test("assessment select is labeled and focusable on mobile", async ({ context, page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockTenantApis(context, { initialTenant: makeTenant() });
  await page.goto("/tenants/101");
  await page.getByRole("button", { name: "Actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Edit Tenant", exact: true }).click();
  const select = page.getByRole("dialog").getByRole("combobox", { name: "Eligible to re-rent" });
  await expect(select).toHaveAccessibleName("Eligible to re-rent");
  await select.focus();
  await expect(select).toBeFocused();
  await select.selectOption("YES");
  await expect(select).toHaveValue("YES");
  await select.selectOption("REVIEW");
  await select.scrollIntoViewIfNeeded();
  await page.screenshot({ path: "/tmp/parcelis-741-select-mobile.png" });
});

test("create tenant validates step 1 on Next and recovers from duplicate email on Save", async ({
  context,
  page,
}) => {
  const createInputs: Array<Record<string, unknown>> = [];
  let createAttempts = 0;

  await context.route("**/trpc/**", async (route) => {
    const url = new URL(route.request().url());
    const procedures = decodeURIComponent(url.pathname.split("/trpc/")[1]!).split(",");
    const isMutation = route.request().method() === "POST";

    if (isMutation && procedures.includes("tenants.create")) {
      createAttempts += 1;
      const body = route.request().postDataJSON() as Record<string, unknown> | Record<string, unknown>[];
      const rawInput = (
        Array.isArray(body) ? body[0] : ((body["0"] as Record<string, unknown> | undefined) ?? body)
      ) as Record<string, unknown>;
      const input = (rawInput?.json as Record<string, unknown> | undefined) ?? rawInput;
      createInputs.push(input);

      if (createAttempts === 1) {
        const errorPayload = {
          error: {
            message: "A tenant with this email already exists.",
            code: -32009,
            data: {
              code: "CONFLICT",
              httpStatus: 409,
              path: "tenants.create",
              reason: "duplicate_tenant_email",
            },
          },
        };
        await route.fulfill({
          status: 409,
          json: url.searchParams.has("batch") ? [errorPayload] : errorPayload,
        });
        return;
      }

      const result = { result: { data: makeTenant({ id: 202, ...input }) } };
      await route.fulfill({ json: url.searchParams.has("batch") ? [result] : result });
      return;
    }

    const results = procedures.map((procedure) => {
      if (procedure === "auth.me") {
        return {
          result: {
            data: {
              user: { id: 1, name: "Manager User", role: "property_manager" },
              permissions: makePermissions(true),
            },
          },
        };
      }
      if (procedure === "tenants.list") return { result: { data: [makeTenant()] } };
      return { result: { data: [] } };
    });

    await route.fulfill({ json: url.searchParams.has("batch") ? results : results[0] });
  });

  await page.goto("/tenants");
  await page.getByRole("button", { name: "Tenant", exact: true }).click();
  const dialog = page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: "Add Tenant", exact: true }) });
  await expect(dialog).toBeVisible();

  await dialog.getByRole("button", { name: "Next", exact: true }).click();
  await expect(dialog.getByText("Enter a first name.")).toBeVisible();
  await expect(dialog.getByText("Enter a last name.")).toBeVisible();
  await expect(dialog.getByText("Enter an email address.")).toBeVisible();
  await expect(dialog.getByRole("textbox", { name: "First Name", exact: true })).toBeFocused();
  expect(createAttempts).toBe(0);

  await dialog.getByRole("textbox", { name: "First Name", exact: true }).fill("Jordan");
  await dialog.getByRole("textbox", { name: "Last Name", exact: true }).fill("Lee");
  await dialog.getByRole("textbox", { name: "Email", exact: true }).fill("alice@example.test");
  await dialog.getByRole("button", { name: "Next", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "Emergency Contact", exact: true })).toBeVisible();

  await dialog.getByRole("textbox", { name: "First Name", exact: true }).fill("Sam");
  await dialog.getByRole("button", { name: "Add Tenant", exact: true }).click();

  await expect(dialog.getByRole("heading", { name: "Tenant Details", exact: true })).toBeVisible();
  await expect(dialog.getByText("A tenant with this email already exists.")).toBeVisible();
  await expect(dialog.getByRole("textbox", { name: "Email", exact: true })).toBeFocused();

  await dialog.getByRole("textbox", { name: "Email", exact: true }).fill("jordan@example.test");
  await expect(dialog.getByText("A tenant with this email already exists.")).toHaveCount(0);

  await dialog.getByRole("button", { name: "Next", exact: true }).click();
  await expect(dialog.getByRole("textbox", { name: "First Name", exact: true })).toHaveValue("Sam");
  await dialog.getByRole("button", { name: "Add Tenant", exact: true }).click();

  await expect(dialog).toHaveCount(0);
  expect(createAttempts).toBe(2);
  expect(createInputs[1]).not.toHaveProperty("rentAgain");
  expect(createInputs[1]).not.toHaveProperty("rentAgainReason");
});
