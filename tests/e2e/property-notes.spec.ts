import { expect, test } from "./fixtures/property";

test.use({ actionTimeout: 15_000 });

test("updates a property and manages notes through the Next.js API", async ({ page, property }) => {
  test.setTimeout(120_000);
  const { name } = property;
  const updatedName = `${name} updated`;
  const noteBody = `Property note for ${name}`;
  const editedNoteBody = `${noteBody} — verified after editing`;
  await test.step("Update the property name and verify it after reloading", async () => {
    await page.goto(`/properties/${property.id}`);
    await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Edit Property", exact: true }).click();
    const drawer = page
      .getByRole("dialog")
      .filter({ has: page.getByRole("heading", { name: "Edit Property", exact: true }) });
    await drawer.getByRole("textbox", { name: "Name", exact: true }).fill(updatedName);
    await drawer.getByRole("button", { name: "Next", exact: true }).click();
    const saved = page.waitForResponse(
      (response) => response.request().method() === "POST" && response.url().includes("properties.update"),
    );
    await drawer.getByRole("button", { name: "Save", exact: true }).click();
    expect((await saved).ok()).toBe(true);
    await expect(drawer).toBeHidden();
    await page.reload();
    await expect(page.getByRole("heading", { name: updatedName, exact: true })).toBeVisible();
  });

  await test.step("Validate blur, live correction, whitespace, over-limit text, and both submit buttons", async () => {
    await page.getByRole("button", { name: "Actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "Add Note", exact: true }).click();
    const drawer = page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: "Notes", exact: true }) });
    const composer = drawer.getByRole("textbox", { name: "New note", exact: true });
    await expect(composer).toHaveAttribute("required", "");
    await composer.focus();
    await composer.blur();
    await expect(drawer.getByText("Enter a note.")).toBeVisible();

    await composer.fill("   ");
    await drawer.getByRole("button", { name: "Add note", exact: true }).first().click();
    await expect(drawer.getByText("Enter a note.")).toBeVisible();

    await composer.fill("a".repeat(5001));
    await expect(drawer.getByText("Note must be 5,000 characters or fewer.")).toBeVisible();

    await composer.fill(noteBody);
    await expect(drawer.getByText("Note must be 5,000 characters or fewer.")).toHaveCount(0);
    await drawer.getByRole("button", { name: "Add note", exact: true }).last().click();
    await expect(drawer.getByText(noteBody, { exact: true })).toBeVisible();
    await expect(composer).toHaveValue("");
    await page.reload();
    await page.getByRole("button", { name: "Actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "Add Note", exact: true }).click();
    await expect(drawer.getByText(noteBody, { exact: true })).toBeVisible();
  });

  await test.step("Edit the note, cancel without losing composer draft, and save", async () => {
    const drawer = page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: "Notes", exact: true }) });
    const composer = drawer.getByRole("textbox", { name: "New note", exact: true });
    await composer.fill("Unsent composer draft");
    await drawer.getByRole("button", { name: "Note actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    await drawer.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(composer).toHaveValue("Unsent composer draft");

    await drawer.getByRole("button", { name: "Note actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    const editBox = drawer.getByRole("textbox", { name: "Edit note", exact: true });
    await editBox.fill("   ");
    await drawer.getByRole("button", { name: "Save", exact: true }).click();
    await expect(drawer.getByText("Enter a note.")).toBeVisible();
    await editBox.fill(editedNoteBody);
    await drawer.getByRole("button", { name: "Save", exact: true }).click();
    await expect(drawer.getByText(editedNoteBody, { exact: true })).toBeVisible();
    await page.reload();
    await page.getByRole("button", { name: "Actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "Add Note", exact: true }).click();
    await expect(drawer.getByText(editedNoteBody, { exact: true })).toBeVisible();
    await expect(drawer.getByRole("textbox", { name: "New note", exact: true })).toHaveValue("");
  });
});
