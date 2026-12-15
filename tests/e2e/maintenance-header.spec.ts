import type { Locator } from "@playwright/test";
import { expect, test } from "./fixtures/authenticated";

async function expectSingleRow(controls: Locator[], width: number) {
  await expect(async () => {
    const boxes = await Promise.all(controls.map((control) => control.boundingBox()));
    let right = 0;
    const rowCenter = boxes[0]!.y + boxes[0]!.height / 2;
    for (const box of boxes) {
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(right);
      expect(Math.abs(box!.y + box!.height / 2 - rowCenter)).toBeLessThanOrEqual(1);
      right = box!.x + box!.width;
    }
    expect(right).toBeLessThanOrEqual(width);
  }).toPass();
}

test("keeps the mobile header aligned for a member without webhook access", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  const organizationResponse = await page.request.get("/trpc/organizations.active");
  expect(organizationResponse.ok()).toBe(true);
  const {
    result: { data: organization },
  } = await organizationResponse.json();
  const activeOrganizationRequest = /\/trpc\/[^?]*organizations\.active/;
  await page.route(activeOrganizationRequest, async (route) => {
    const url = new URL(route.request().url());
    const procedures = decodeURIComponent(url.pathname.split("/trpc/")[1]!).split(",");
    const response = await route.fetch();
    const body = await response.json();
    const member = { result: { data: { ...organization, role: "member" } } };
    if (url.searchParams.has("batch")) body[procedures.indexOf("organizations.active")] = member;
    await route.fulfill({ response, json: url.searchParams.has("batch") ? body : member });
  });

  await Promise.all([
    page.waitForResponse(activeOrganizationRequest),
    page.goto(`/o/${organization.slug}/maintenance`),
  ]);
  await expect(page.getByRole("heading", { name: "Maintenance dashboard" })).toBeVisible();
  await expectSingleRow(
    [
      page.getByRole("button", { name: "Open navigation" }),
      page.getByRole("main").getByRole("link", { name: "Portfolio", exact: true }),
      page.getByRole("button", { name: "New Item", exact: true }),
    ],
    320,
  );
  await expect(page.getByRole("link", { name: "Manage webhooks" })).toHaveCount(0);
});

for (const theme of ["light", "dark"] as const) {
  test(`keeps the Maintenance header on one row in ${theme} mode`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 844 });
    await page.addInitScript((theme) => localStorage.setItem("parcelis-theme", theme), theme);
    await page.goto("/maintenance");
    await expect(page.locator("html")).toHaveClass(new RegExp(`\\b${theme}\\b`));

    const nav = page.getByRole("button", { name: "Open navigation" });
    const portfolio = page.getByRole("main").getByRole("link", { name: "Portfolio", exact: true });
    const webhooks = page.getByRole("link", { name: "Manage webhooks", exact: true });
    const create = page.getByRole("button", { name: "New Item", exact: true });
    await expect(webhooks).toBeVisible();

    for (const width of [320, 375, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await expectSingleRow([nav, portfolio, webhooks, create], width);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }

    const desktopCreate = page.getByRole("button", { name: "New Maintenance Item", exact: true });
    for (const width of [768, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await expectSingleRow(
        width < 1024 ? [nav, portfolio, webhooks, desktopCreate] : [portfolio, webhooks, desktopCreate],
        width,
      );
      expect(await webhooks.innerText()).toContain("Manage webhooks");
    }

    await page.setViewportSize({ width: 320, height: 844 });
    await create.click();
    const drawer = page.getByRole("dialog").filter({
      has: page.getByRole("heading", { name: "New Maintenance Item", exact: true }),
    });
    await expect(drawer).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();

    await webhooks.focus();
    await expect(webhooks).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/settings\/organization\/webhooks\?event=maintenance\.ticket\.created$/);
    await expect(page.getByRole("heading", { name: "Webhooks", exact: true })).toBeVisible();
    await portfolio.click();
    await expect(page).toHaveURL(/\/(?:o\/[^/?]+)?\/?$/);
  });
}
