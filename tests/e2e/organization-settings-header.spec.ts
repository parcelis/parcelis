import { expect, test } from "./fixtures/authenticated";

for (const section of ["email", "installation"]) {
  test(`keeps one mobile navigation button beside Portfolio in ${section} settings`, async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(`/settings/organization/${section}`);
    const header = page.locator("main > section > header");
    const portfolio = header.getByRole("link", { name: "Portfolio" });
    const menu = page.getByRole("button", { name: "Open navigation" });
    await expect(portfolio).toBeVisible();
    await expect(header.locator('[aria-label="Parcelis"]')).toHaveCount(0);

    for (const width of [375, 800]) {
      await page.setViewportSize({ width, height: 812 });
      await expect(menu).toBeVisible();
      const button = await menu.boundingBox();
      const link = await portfolio.boundingBox();
      expect(button!.x + button!.width).toBeLessThan(link!.x);
    }

    await menu.click();
    await expect(page.getByRole("complementary", { name: "Primary navigation" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toBeVisible();

    await page.setViewportSize({ width: 1280, height: 812 });
    await expect(menu).toBeHidden();
    await expect(portfolio).toBeVisible();
  });
}
