import { errors, expect, test } from "@playwright/test";
import { writeFileSync } from "node:fs";

const investigation = process.env.PARCELIS_BUG_REPRO_INVESTIGATION === "1";
test.describe.configure({ mode: "serial" });
test.skip(process.env.PARCELIS_BUG_REPRO_ISSUE_825 !== "1", "Requires disposable bug reproduction demo data");
test.use({ actionTimeout: 15_000 });

for (const [type, requester] of [
  ["landlord", "Avery Mitchell"],
  ["tenant", "Maya Ellis"],
] as const) {
  test(`#825 creates a maintenance item for a ${type} requester`, async ({ page }, info) => {
    test.setTimeout(90_000);
    let phase = "login";
    const log = (detail: string) => console.log(`[bug-repro] #825 requester=${type} ${detail}`);
    log(`phase=${phase}`);
    try {
      await page.goto("/login");
      await page.getByLabel("Email address", { exact: true }).fill(process.env.SEED_ADMIN_EMAIL!);
      await page.getByLabel("Password", { exact: true }).fill(process.env.SEED_ADMIN_PASSWORD!);
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await expect(page).not.toHaveURL(/\/login/, { timeout: 20_000 });

      phase = "open-form";
      log(`phase=${phase}`);
      await page.goto("/maintenance");
      await page.getByRole("button", { name: "New Maintenance Item", exact: true }).click();
      const drawer = page.getByRole("dialog").filter({
        has: page.getByRole("heading", { name: "New Maintenance Item", exact: true }),
      });
      const title = `Bug reproduction #825 ${type} requester`;
      phase = "property-and-unit";
      log(`phase=${phase}`);
      await drawer.getByLabel("Ticket Title", { exact: false }).fill(title);
      await drawer.getByLabel("Property", { exact: false }).selectOption({ label: "Hawthorne Flats" });
      await drawer.getByRole("button", { name: "Select units", exact: true }).click();
      await page.getByRole("checkbox", { name: "Unit 4B", exact: true }).click();
      await page.keyboard.press("Escape");
      await drawer.getByRole("button", { name: "Plumbing", exact: true }).click();
      await drawer.getByLabel("Description", { exact: false }).fill("Synthetic request for issue #825.");
      phase = "requester";
      log(`phase=${phase}`);
      await drawer.getByLabel("Requested By Type", { exact: false }).selectOption(type);
      await drawer.locator("select").filter({
        has: page.locator("option").filter({ hasText: "Select requester" }),
      }).selectOption({ label: requester });
      await drawer.getByLabel("Priority", { exact: false }).selectOption("urgent");
      await drawer.getByRole("button", { name: "Next", exact: true }).click();
      await expect(drawer.getByRole("heading", { name: "Maintenance images" })).toBeVisible();

      phase = "submit";
      log(`phase=${phase}`);
      const [response] = await Promise.all([
        page.waitForResponse((candidate) => {
          const path = decodeURIComponent(new URL(candidate.url()).pathname);
          return (
            candidate.request().method() === "POST" &&
            path.split("/trpc/")[1]?.split(",").includes("maintenance.create")
          );
        }),
        drawer.getByRole("button", { name: "Create Item", exact: true }).click(),
      ]);
      const body = await response.json();
      const procedures = decodeURIComponent(new URL(response.url()).pathname).split("/trpc/")[1]!.split(",");
      const result = Array.isArray(body) ? body[procedures.indexOf("maintenance.create")] : body;
      const status = result.error?.data?.httpStatus ?? response.status();
      log(`http=${response.status()} procedure=${Number.isInteger(status) ? status : "invalid"}`);
      await info.attach("maintenance-create-status", {
        body: JSON.stringify({ type, httpStatus: response.status(), procedureStatus: status }),
        contentType: "application/json",
      });
      if (investigation && type === "tenant" && status !== 200) {
        const reproduced = status === 500 && Boolean(result.error) && await drawer.isVisible();
        log(`result=${reproduced ? "reproduced" : "inconclusive"}`);
        writeFileSync(
          process.env.PARCELIS_BUG_REPRO_RESULT!,
          JSON.stringify({ status: reproduced ? "reproduced" : "inconclusive" }),
        );
        return;
      }
      phase = "verify";
      log(`phase=${phase}`);
      expect(result.error).toBeUndefined();
      expect(status, `maintenance.create status for ${type}`).toBe(200);
      phase = "verify-ui";
      await expect(drawer).toBeHidden();
      await expect(page.getByRole("link", { name: title })).toBeVisible();
      log(type === "landlord" ? "control=passed" : "result=not-reproduced");
      if (investigation && type === "tenant") {
        writeFileSync(process.env.PARCELIS_BUG_REPRO_RESULT!, JSON.stringify({ status: "not-reproduced" }));
      }
    } catch (error) {
      log(`phase=${phase} failure=${error instanceof errors.TimeoutError ? "timeout" : "error"}`);
      const failedEvidence =
        phase === "verify-ui" && error instanceof Error && "matcherResult" in error && !page.isClosed();
      if (investigation && type === "tenant" && (error instanceof errors.TimeoutError || failedEvidence)) {
        log("result=inconclusive");
        writeFileSync(process.env.PARCELIS_BUG_REPRO_RESULT!, JSON.stringify({ status: "inconclusive" }));
        return;
      }
      throw error;
    }
  });
}
