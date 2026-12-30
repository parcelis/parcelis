import { createRequire } from "node:module";
import { resolve } from "node:path";
const nextAuthCookieName = process.env.NEXTAUTH_URL?.startsWith("https://")
  ? "__Secure-next-auth.session-token"
  : "next-auth.session-token";
import { expect, test } from "@playwright/test";

const { encode } = createRequire(resolve(__dirname, "../../apps/web/package.json"))("next-auth/jwt");

async function mockAuthentication(
  context: import("@playwright/test").BrowserContext,
  authenticated: boolean,
  kind?: "tenant",
) {
  let signedIn = authenticated;
  if (authenticated) {
    const secret = process.env.NEXTAUTH_SECRET;
    if (!secret?.trim()) throw new Error("NEXTAUTH_SECRET is required for JWT browser tests.");
    const baseURL = test.info().project.use.baseURL!;
    await context.addCookies([
      { name: nextAuthCookieName, value: await encode({ token: { sub: "7", kind }, secret }), url: baseURL },
    ]);
  }
  const user = { id: 7, name: "JWT User", email: "jwt@example.test", role: "property_manager" };
  await context.route("**/api/auth/session", (route) => {
    const expires = new Date(Date.now() + 604_800_000).toISOString();
    const session = kind === "tenant" ? { expires } : { user, expires };
    return route.fulfill({ json: signedIn ? session : null });
  });
  await context.route("**/api/auth/signout", async (route) => {
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    const sessionCookie = response
      .headersArray()
      .find(({ name, value }) => name.toLowerCase() === "set-cookie" && value.startsWith(`${nextAuthCookieName}=`));
    expect(sessionCookie?.value).toMatch(/Max-Age=0/i);
    signedIn = false;
    await route.fulfill({ response });
  });
  await context.route("**/trpc/**", async (route) => {
    const url = new URL(route.request().url());
    const procedures = decodeURIComponent(url.pathname.split("/trpc/")[1]!).split(",");
    const results = procedures.map((procedure) => ({
      result: {
        data: procedure === "auth.me" ? { user, permissions: {} } : procedure === "organizations.active" ? null : [],
      },
    }));
    await route.fulfill({ json: url.searchParams.has("batch") ? results : results[0] });
  });
}

test("NextAuth redirects unauthenticated workspace visits to login", async ({ page, context }) => {
  await mockAuthentication(context, false);
  await page.goto("/settings/jobs");
  await expect(page).toHaveURL(/\/login(?:\?|$)/);
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
});

test("portal routes require a tenant session even when a staff session exists", async ({ page, context }) => {
  await page.goto("/portal");
  await expect(page).toHaveURL(/\/portal\/login$/);

  await mockAuthentication(context, true);
  await page.goto("/o/portfolio/portal");
  await expect(page).toHaveURL(/\/portal\/login$/);
  await page.goto("/portal");
  await expect(page).toHaveURL(/\/portal\/login$/);
});

test("tenant sessions cannot enter the staff workspace", async ({ page, context }) => {
  await mockAuthentication(context, true, "tenant");
  await page.goto("/properties");
  await expect(page).toHaveURL(/\/login\?next=%2Fproperties$/);
  await page.goto("/leases");
  await expect(page).toHaveURL(/\/login\?next=%2Fleases&reason=session-ended$/);
});

test("NextAuth sign-out redirects every open workspace tab", async ({ page, context }) => {
  await mockAuthentication(context, true);
  await page.goto("/settings/jobs");
  await expect(page.getByText("Administrator access is required.")).toBeVisible();
  const otherTab = await context.newPage();
  await otherTab.goto("/settings/jobs");
  await expect(otherTab.getByText("Administrator access is required.")).toBeVisible();
  await page.bringToFront();
  await page.getByRole("button", { name: "Open account menu" }).click();
  await page.getByRole("menuitem", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL(/\/login(?:\?|$)/);
  await expect(otherTab).toHaveURL(/\/login(?:\?|$)/);
});

test("password reset signs out through NextAuth", async ({ page, context }) => {
  await mockAuthentication(context, true);
  await page.route("**/trpc/auth.resetPassword*", (route) =>
    route.fulfill({ json: [{ result: { data: { success: true } } }] }),
  );
  await page.goto("/login?mode=reset#token=test-reset-token");
  await page.getByLabel("New password", { exact: true }).fill("Replacement-password-123!");
  await page.getByLabel("Confirm new password", { exact: true }).fill("Replacement-password-123!");
  const signedOut = page.waitForRequest(
    (request) => request.url().endsWith("/api/auth/signout") && request.method() === "POST",
  );
  await page.getByRole("button", { name: "Reset password", exact: true }).click();
  await signedOut;
  await expect(page.getByText("Your password has been reset. Sign in with your new password.")).toBeVisible();
  expect((await context.cookies()).some((cookie) => cookie.name === nextAuthCookieName)).toBe(false);
});

test("tenant sign-in masks the password and lets tenants reveal it", async ({ page }) => {
  await page.goto("/portal/login");
  const password = page.getByLabel("Password", { exact: true });
  await expect(password).toHaveAttribute("type", "password");
  await page.getByRole("button", { name: "Show password" }).click();
  await expect(password).toHaveAttribute("type", "text");
  await page.getByRole("button", { name: "Hide password" }).click();
  await expect(password).toHaveAttribute("type", "password");
});

test("a seeded tenant can sign in, use mobile navigation, and sign out", async ({ page }) => {
  const password = process.env.SEED_TENANT_PORTAL_PASSWORD;
  test.skip(!password, "Run the development demo seed with SEED_TENANT_PORTAL_PASSWORD to enable this test.");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/portal");
  await page.getByLabel("Email address", { exact: true }).fill("maya.ellis@example.com");
  await page.getByLabel("Password", { exact: true }).fill(password!);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Welcome, Maya Ellis" })).toBeVisible();
  const overview = await page.request.get("/trpc/tenantPortal.overview");
  expect(overview.ok()).toBe(true);
  const { profiles } = (await overview.json()).result.data as { profiles: { organization: { name: string } }[] };
  const organizationNames = [...new Set(profiles.map(({ organization }) => organization.name))].join(" · ");
  expect(organizationNames).not.toBe("");
  await expect(page.locator("main > header > p")).toHaveText(organizationNames);

  const openNavigation = page.getByRole("button", { name: "Open navigation" });
  await openNavigation.click();
  await expect(page.getByRole("complementary", { name: "Tenant portal navigation" })).toBeVisible();
  await expect(page.locator("[data-mobile-nav-close]")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(openNavigation).toBeFocused();

  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL(/\/portal\/login$/);
  expect((await page.request.get("/trpc/tenantPortal.overview")).status()).toBe(401);
});
