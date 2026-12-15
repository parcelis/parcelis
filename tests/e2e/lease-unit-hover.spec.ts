import type { Locator } from "@playwright/test";
import { expect, test } from "@playwright/test";

async function expectReadableRow(row: Locator) {
  await row.evaluate(async (element) => {
    await Promise.all(element.getAnimations().map((animation) => animation.finished.catch(() => {})));
  });
  await expect(async () => {
    const ratios = await row.locator(".text-parcelis-charcoal, .text-parcelis-gray").evaluateAll((elements) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const context = canvas.getContext("2d", { willReadFrequently: true })!;
      const rgba = (value: string) => {
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = value;
        context.fillRect(0, 0, 1, 1);
        const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
        return [r!, g!, b!, a! / 255];
      };
      const over = (front: number[], back: number[]) => [
        ...front.slice(0, 3).map((channel, index) => channel * front[3]! + back[index]! * (1 - front[3]!)),
        1,
      ];
      const luminance = (color: number[]) =>
        color.slice(0, 3).reduce((sum, channel, index) => {
          const value = channel / 255;
          return (
            sum +
            (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4) * [0.2126, 0.7152, 0.0722][index]!
          );
        }, 0);
      return elements
        .filter((element) => element.textContent?.trim())
        .map((element) => {
          const ancestors: Element[] = [];
          for (let node: Element | null = element; node; node = node.parentElement) ancestors.unshift(node);
          const background = ancestors.reduce(
            (color, node) => over(rgba(getComputedStyle(node).backgroundColor), color),
            [255, 255, 255, 1],
          );
          const foreground = over(rgba(getComputedStyle(element).color), background);
          const values = [luminance(foreground), luminance(background)];
          return (Math.max(...values) + 0.05) / (Math.min(...values) + 0.05);
        });
    });
    expect(ratios.length).toBeGreaterThan(0);
    for (const ratio of ratios) expect(ratio).toBeGreaterThanOrEqual(4.5);
  }).toPass({ timeout: 5000 });
}

for (const theme of ["dark", "light"] as const) {
  test(`lease unit text stays readable before and after selection on hover in ${theme} mode`, async ({ page }) => {
    await page.addInitScript((value) => localStorage.setItem("parcelis-theme", value), theme);
    await page.route("**/api/auth/session", (route) =>
      route.fulfill({ json: { user: { id: "7", name: "Test manager" }, expires: "2099-01-01T00:00:00.000Z" } }),
    );
    let draftKey = "";
    await page.route("**/trpc/**", async (route) => {
      const url = new URL(route.request().url());
      const procedures = decodeURIComponent(url.pathname.split("/trpc/")[1]!).split(",");
      const inputs = JSON.parse(route.request().postData() ?? url.searchParams.get("input") ?? "{}");
      const results = procedures.map((procedure, index) => {
        let data: unknown = [];
        if (procedure === "organizations.active") data = null;
        if (procedure === "auth.me")
          data = {
            user: { id: 7, role: "property_manager" },
            permissions: Object.fromEntries(
              ["properties", "units", "leases", "tenants", "invoices"].map((resource) => [
                resource,
                { view: true, create: true },
              ]),
            ),
          };
        if (procedure === "properties.list")
          data = [
            {
              id: 2,
              name: "Contrast House",
              status: "active",
              line1: "123 Test Street",
              city: "Austin",
              region: "TX",
              postalCode: "78701",
              units: [
                { id: 3, name: "101", isOccupied: false, marketRateCents: 215000 },
                { id: 4, name: "102", isOccupied: true, marketRateCents: 200000 },
              ],
            },
          ];
        if (procedure === "leases.createDraft") {
          draftKey = inputs[String(index)]?.leaseDraftKey ?? inputs.leaseDraftKey;
          data = { id: 900, revision: 0, leaseDraftKey: draftKey };
        }
        if (procedure === "leases.draftByKey") data = { id: 900, revision: 0, leaseDraftKey: draftKey };
        return { result: { data } };
      });
      await route.fulfill({ json: url.searchParams.has("batch") ? results : results[0] });
    });
    await page.goto("/leases/new");
    await expect(page.locator("html")).toHaveClass(new RegExp(`\\b${theme}\\b`));
    await page.getByRole("button", { name: "Expand Contrast House units" }).click();
    const radio = page.locator('input[name="lease-unit"][value="3"]');
    const row = page.getByRole("row").filter({ has: radio });
    await row.hover();
    await expectReadableRow(row);
    await radio.click();
    await expect(radio).toBeChecked();
    await expect(row).toHaveAttribute("aria-selected", "true");
    await page.getByRole("button", { name: "Add Property", exact: true }).hover();
    await expectReadableRow(row);
    await row.hover();
    await expectReadableRow(row);
    await test.info().attach("selected-unit-hover", {
      body: await page.screenshot(),
      contentType: "image/png",
    });
    await page.getByRole("radio", { name: "All Properties", exact: true }).click();
    await expect(page.locator('input[name="lease-unit"][value="4"]')).toBeDisabled();
    await page.getByRole("button", { name: "Grouped By Property", exact: true }).click();
    await row.hover();
    await expectReadableRow(row);
    await expect(radio).toBeChecked();
  });
}
