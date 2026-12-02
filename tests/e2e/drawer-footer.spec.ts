import { expect, test } from "./fixtures/authenticated";

test.use({ hasTouch: true });

test("keeps Add Property footer actions usable on phones and desktop", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/properties");
  // The Next.js development indicator can cover the drawer's bottom-left action.
  await page.addStyleTag({ content: "nextjs-portal { display: none; }" });
  await page.getByRole("button", { name: "Property", exact: true }).click();
  const drawer = page.getByRole("dialog").filter({
    has: page.getByRole("heading", { name: "Add Property", exact: true }),
  });
  await drawer.getByRole("textbox", { name: "Name", exact: true }).fill("Mobile footer test");
  await drawer.getByRole("button", { name: "Show property address details" }).click();
  await page.getByRole("textbox", { name: "Address Line 1", exact: true }).fill("123 Main Street");
  await page.getByRole("textbox", { name: "City", exact: true }).fill("Chicago");
  await page.getByRole("textbox", { name: "State", exact: true }).fill("IL");
  await page.getByRole("textbox", { name: "Postal Code", exact: true }).fill("60601");
  const propertyDetails = drawer.getByRole("heading", { name: "Property Details", exact: true });
  await propertyDetails.click();
  await drawer.getByRole("spinbutton", { name: "Units", exact: true }).fill("1");

  const cancel = drawer.getByRole("button", { name: "Cancel", exact: true });
  const next = drawer.getByRole("button", { name: "Next", exact: true });
  await expect(cancel).toBeInViewport({ ratio: 1 });
  await expect(next).toBeInViewport({ ratio: 1 });
  await next.click();

  const actions = drawer.getByRole("button", { name: "Actions", exact: true });
  const back = drawer.getByRole("button", { name: "Back", exact: true });
  const createProperty = drawer.getByRole("button", { name: "Create Property", exact: true });
  await expect(cancel).toBeHidden();
  await expect(back).toBeHidden();
  await drawer.getByRole("textbox", { name: "Unit Name", exact: true }).fill("Unit 1");
  await drawer.getByRole("spinbutton", { name: "Market Rate", exact: true }).fill("950");
  await expect(createProperty).toBeInViewport({ ratio: 1 });
  await createProperty.tap({ trial: true });
  await page.setViewportSize({ width: 320, height: 844 });
  await expect(actions).toBeInViewport({ ratio: 1 });
  await expect(createProperty).toBeInViewport({ ratio: 1 });

  await actions.press("Enter");
  await expect(drawer.getByRole("menuitem", { name: "Back" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(drawer.getByRole("menu")).toBeHidden();
  await expect(actions).toBeFocused();
  await actions.tap();
  await drawer.getByRole("menuitem", { name: "Back" }).tap();
  await expect(propertyDetails).toBeVisible();

  await next.click();
  await actions.click();
  await drawer.getByRole("menuitem", { name: "Cancel" }).click();
  const discard = page.getByRole("alertdialog");
  await expect(discard).toBeVisible();
  await discard.getByRole("button", { name: "Keep Editing" }).click();

  await page.setViewportSize({ width: 640, height: 844 });
  await expect(actions).toBeHidden();
  await expect(cancel).toBeInViewport({ ratio: 1 });
  await expect(back).toBeInViewport({ ratio: 1 });
  await expect(createProperty).toBeInViewport({ ratio: 1 });
  await back.click();
  await expect(propertyDetails).toBeVisible();
  await cancel.click();
  await discard.getByRole("button", { name: "Discard" }).click();
  await expect(drawer).toBeHidden();
});
