import { test, expect, errors, type Page, type Locator } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import { validatePlan, classify } from "../../scripts/bug-repro/plan.mjs";

const origin = "http://localhost:30000";
const allowed = new Set([origin, "http://localhost:9001"]);
type Selector = {
  by: "role" | "label" | "text" | "testid";
  role: Parameters<Page["getByRole"]>[0];
  name: string;
  op: string;
  value: string;
};
const planPath = process.env.PARCELIS_BUG_REPRO_PLAN;
test.skip(!planPath, "bug reproduction plans are run explicitly");

function locate(page: Page, s: Selector): Locator {
  if (s.by === "role") return page.getByRole(s.role, { name: s.name, exact: true });
  if (s.by === "label") return page.getByLabel(s.name, { exact: true });
  if (s.by === "text") return page.getByText(s.name, { exact: true });
  return page.getByTestId(s.name);
}
async function assertion(page: Page, s: Selector) {
  const locator = locate(page, s);
  try {
    if (s.op === "visible") await expect(locator).toBeVisible({ timeout: 5000 });
    if (s.op === "hidden") await expect(locator).toBeHidden({ timeout: 5000 });
    if (s.op === "text") await expect(locator).toHaveText(s.value, { timeout: 5000 });
    return true;
  } catch (error) {
    if (error instanceof Error && "matcherResult" in error && !page.isClosed()) return false;
    throw error;
  }
}

test("investigate issue plan", async ({ page, context }, info) => {
  test.setTimeout(90_000);
  const plan = validatePlan(JSON.parse(readFileSync(planPath!, "utf8")));
  test.skip(plan.kind !== "test", "No executable plan");
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    return allowed.has(url.origin) ? route.continue() : route.abort();
  });
  await context.routeWebSocket("**/*", (ws) => ws.close());
  console.log(`[bug-repro] setup authenticated=${plan.authenticated} steps=${plan.steps.length}`);
  await page.goto(origin + "/login");
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
  if (plan.authenticated) {
    await page.getByRole("textbox", { name: "Email address" }).fill(process.env.SEED_ADMIN_EMAIL!);
    await page.getByLabel("Password", { exact: true }).fill(process.env.SEED_ADMIN_PASSWORD!);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).not.toHaveURL(/\/login/, { timeout: 15000 });
  }
  let status = "inconclusive";
  let phase = "";
  try {
    for (const [index, step] of plan.steps.entries()) {
      phase = `step=${index + 1}/${plan.steps.length} op=${step.op} by=${step.by ?? "route"}`;
      console.log(`[bug-repro] ${phase}`);
      if (step.op === "goto") {
        const response = await page.goto(origin + step.path);
        console.log(`[bug-repro] navigation http=${response?.status() ?? "none"}`);
        if (response && !response.ok()) throw Error("Navigation failed");
        if (new URL(page.url()).origin !== origin) throw Error("Navigation left the local app");
      } else {
        const locator = locate(page, step as Selector);
        if (step.op === "click") await locator.click({ timeout: 5000 });
        if (step.op === "selectOption") {
          await locator.selectOption({ label: step.value }, { timeout: 5000 });
        }
        if (step.op === "fill") await locator.fill(step.value, { timeout: 5000 });
        if (step.op === "check") await locator.check({ timeout: 5000 });
        if (step.op === "uncheck") await locator.uncheck({ timeout: 5000 });
        if (step.op === "press") await locator.press(step.value, { timeout: 5000 });
      }
    }
    phase = `assertion=expected op=${plan.expected.op}`;
    console.log(`[bug-repro] ${phase}`);
    const expected = await assertion(page, plan.expected as Selector);
    phase = `assertion=observed op=${plan.observed.op}`;
    console.log(`[bug-repro] ${phase}`);
    const observed = await assertion(page, plan.observed as Selector);
    console.log(`[bug-repro] expected=${expected} observed=${observed}`);
    status = classify({ expected, observed });
  } catch (error) {
    if (!(error instanceof errors.TimeoutError)) throw error;
    console.log(`[bug-repro] timeout ${phase}`);
  }
  console.log(`[bug-repro] result=${status}`);
  await page.screenshot({ path: info.outputPath("state.png"), fullPage: true });
  writeFileSync(process.env.PARCELIS_BUG_REPRO_RESULT!, JSON.stringify({ status }) + "\n");
  if (process.env.PARCELIS_BUG_REPRO_INVESTIGATION !== "1") {
    expect(status, "Expected behavior regression check").toBe("not-reproduced");
  }
});
