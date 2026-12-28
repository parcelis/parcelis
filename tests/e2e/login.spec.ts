import { expect, test } from "@playwright/test";

test("offers both account types from the public sign-in link", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/login");

  await page.getByRole("link", { name: "Tenant sign-in" }).click();
  await expect(page).toHaveURL(/\/portal\/login$/);
  await expect(page.getByRole("heading", { name: "Sign in to the tenant portal" })).toBeVisible();

  await page.getByRole("link", { name: "Back to account selection" }).click();
  await page.getByRole("link", { name: "Staff sign-in" }).click();
  await expect(page).toHaveURL(/\/login\?account=staff$/);
  await expect(page.getByRole("button", { name: "Forgot your password?" })).toBeVisible();
});

test("uses tenant credentials and returns to the requested portal URL", async ({ page }) => {
  const destination = "/portal?tab=overview";
  await page.goto(destination);
  await expect(page).toHaveURL(/\/portal\/login\?next=%2Fportal%3Ftab%3Doverview$/);

  await page.route("**/api/auth/providers", (route) =>
    route.fulfill({ json: { "tenant-credentials": { id: "tenant-credentials", type: "credentials" } } }),
  );
  await page.route("**/api/auth/csrf", (route) => route.fulfill({ json: { csrfToken: "test-token" } }));
  await page.route("**/api/auth/callback/tenant-credentials", (route) => {
    const body = new URLSearchParams(route.request().postData() ?? "");
    expect(body.get("callbackUrl")).toBe(destination);
    return route.fulfill({ json: { url: new URL(destination, page.url()).href } });
  });
  await page.route(`**${destination}`, (route) => route.fulfill({ body: "Tenant portal" }));

  await page.getByLabel("Email", { exact: true }).fill("tenant@example.test");
  await page.getByLabel("Password", { exact: true }).fill("test-password-123");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/portal\?tab=overview$/);
});

test("loads the sign-in page", async ({ page }) => {
  await page.goto("/");

  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Email address" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Password" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
});

test("opens the password-reset request form", async ({ page }) => {
  await page.goto("/");

  await page.getByRole("button", { name: "Forgot your password?" }).click();

  await expect(page.getByRole("heading", { name: "Reset your password" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Email address" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Send reset link" })).toBeVisible();
});

test("opens the new-password form from a reset link", async ({ page }) => {
  await page.goto("/login?mode=reset&token=preview-token");

  await expect(page.getByRole("heading", { name: "Choose a new password" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "New password", exact: true })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Confirm new password", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Reset password" })).toBeVisible();
});
