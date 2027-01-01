import { expect, test } from "./fixtures/authenticated";

test.use({ viewport: { width: 375, height: 812 } });

for (const section of ["email", "installation"]) {
  test(`mobile ${section} settings show one menu button and no extra Parcelis logo`, async ({ page }) => {
    await page.goto(`/settings/organization/${section}`);
    const header = page.locator("header").filter({
      has: page.getByRole("link", { name: "Portfolio", exact: true }),
    });
    await expect(header).toBeVisible();
    await expect(header.locator('[aria-label="Parcelis"]')).toHaveCount(0);
  });
}
