import { randomUUID } from "node:crypto";
import { expect, test } from "./fixtures/authenticated";

const settingsPath = "/settings/organization/webhooks";
const selectedEvent = "maintenance.ticket.created";

test("manages webhooks from the table and views the latest production and test results", async ({ page }) => {
  test.setTimeout(60_000);
  const endpointId = randomUUID();
  let currentEndpointId = endpointId;
  let maskedDestination = "https://receiver.parcelis.dev/••••";
  const createdAt = "2026-11-28T12:00:00Z";
  const production = {
    status: "sent",
    createdAt,
    attempts: [{ status: "sent", finishedAt: createdAt, httpStatus: 204 }],
  };
  const queued = {
    status: "queued",
    createdAt,
    attempts: [{ status: "queued" }],
  };
  const failed = {
    ...queued,
    status: "failed",
    attempts: [{ status: "failed", finishedAt: createdAt, httpStatus: 403, error: "http_error" }],
  };
  let configured = false;
  let enabled = true;
  let testReads = 0;
  let testRequested = false;
  let signingSecret: string | undefined;
  let destination = "https://receiver.parcelis.dev/private-hook?token=example";
  let loadFailed = false;
  let resultsFailed = false;
  let hasProductionDelivery = false;
  let createAttempts = 0;
  const retryCreateResponse = Promise.withResolvers<void>();
  const firstResultsResponse = Promise.withResolvers<void>();

  await page.route("**/trpc/webhookSettings.*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const procedures = url.pathname.split("/").at(-1)!.split(",");
    const batched = url.searchParams.has("batch");
    const body =
      request.method() === "POST" ? request.postDataJSON() : JSON.parse(url.searchParams.get("input") ?? "null");
    const responses = await Promise.all(
      procedures.map(async (path, index) => {
        const procedure = path.split(".").at(-1);
        const input = batched ? body?.[String(index)] : body;
        let data: unknown = null;
        if ((procedure === "get" && loadFailed) || (procedure === "deliveryResults" && resultsFailed)) {
          return {
            error: { message: "Unavailable", code: -32603, data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500 } },
          };
        }
        switch (procedure) {
          case "get":
            if (configured)
              data = {
                id: currentEndpointId,
                maskedDestination,
                eventTypes: [selectedEvent],
                enabled,
                createdAt,
              };
            break;
          case "deliveryResults":
            expect(input).toEqual({ endpointId });
            await firstResultsResponse.promise;
            data = {
              latestProduction: hasProductionDelivery ? production : null,
              latestTest: testRequested ? (testReads++ === 0 ? queued : failed) : null,
            };
            break;
          case "destination":
            expect(input).toEqual({ endpointId });
            data = { destination };
            break;
          case "create":
            if (++createAttempts < 3) {
              return {
                error: {
                  message: "The receiver could not be reached.",
                  code: -32603,
                  data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500 },
                },
              };
            }
            await retryCreateResponse.promise;
            expect(input).toMatchObject({
              destination,
              eventType: selectedEvent,
            });
            signingSecret = input.signingSecret;
            configured = true;
            break;
          case "update":
            expect(input.endpointId).toBe(endpointId);
            if (input.destination !== undefined) {
              expect(input.destination).not.toBe(destination);
              destination = input.destination;
            }
            if (input.enabled !== undefined) enabled = input.enabled;
            if (input.signingSecret !== undefined) signingSecret = input.signingSecret;
            break;
          case "sendTest":
            expect(input).toEqual({ endpointId });
            testRequested = true;
            break;
          case "delete":
            expect(input).toEqual({ endpointId });
            configured = false;
            break;
          default:
            throw new Error(`Unexpected webhook procedure ${procedure}`);
        }
        return { result: { data } };
      }),
    );
    await route.fulfill({
      status: responses.every((response) => "error" in response) ? 500 : 200,
      json: batched ? responses : responses[0],
    });
  });

  await page.goto("/maintenance");
  await page.getByRole("link", { name: "Manage webhooks" }).click();
  await expect(page).toHaveURL(new RegExp(`${settingsPath}\\?event=maintenance\\.ticket\\.created$`));
  await expect(page.getByText("No webhook configured.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Webhooks", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { name: "Webhooks", exact: true })).toHaveCount(1);

  await page.getByRole("button", { name: "Create webhook" }).click();
  const removeTrigger = page.getByRole("button", { name: "Remove Maintenance ticket created" });
  const trigger = page.getByRole("combobox", { name: "Trigger event", exact: true });
  await expect(removeTrigger).toBeVisible();
  await page.getByLabel("Webhook URL").fill(destination);
  await removeTrigger.click();
  await expect(page.getByRole("option", { name: "Maintenance ticket created" })).toBeVisible();
  await trigger.fill("unknown");
  await expect(page.getByText("No matching options.")).toBeVisible();
  await page.getByRole("button", { name: "Save webhook" }).click();
  await expect(page.getByText("Select a trigger event.")).toBeVisible();
  await trigger.fill("maintenance.ticket");
  await trigger.press("Enter");
  await expect(removeTrigger).toBeVisible();
  await expect(page.getByLabel("Signing secret (optional)")).toHaveValue("");
  const saveWebhook = page.getByRole("button", { name: "Save webhook" });
  const saveError = page.getByRole("alert").filter({ hasText: "The receiver could not be reached." });
  await saveWebhook.click();
  await expect(saveError).toBeVisible();
  destination = "https://receiver.parcelis.dev/replacement";
  await page.getByLabel("Webhook URL").fill(destination);
  await expect(saveError).toBeHidden();
  await saveWebhook.click();
  await expect(saveError).toBeVisible();
  await saveWebhook.click();
  await expect(page.getByRole("button", { name: "Saving…" })).toBeDisabled();
  await expect(saveError).toBeHidden();
  retryCreateResponse.resolve();
  const table = page.getByRole("table", { name: "Outbound webhooks" });
  await expect(table.getByRole("columnheader")).toHaveText(["Webhook", "Status", "Event", "Created", "Actions"]);
  const row = table.getByRole("row").filter({ hasText: "https://receiver.parcelis.dev/••••" });
  await expect(row.getByRole("cell").filter({ hasText: "Nov 28, 2026" })).toBeVisible();
  await expect(row).toContainText("Maintenance ticket created");
  const actions = row.getByRole("button", { name: "Webhook actions" });
  const menu = page.getByRole("menu");
  const selectAction = async (name: string) => {
    await actions.click();
    await menu.getByRole("menuitem", { name, exact: true }).click();
  };
  await actions.press("Enter");
  await expect(menu.getByRole("menuitem")).toHaveText(["Logs", "Edit", "Delete"]);
  await page.keyboard.press("Escape");
  expect(signingSecret).toBeUndefined();

  await selectAction("Edit");
  await expect(page.getByLabel("Webhook URL")).toHaveValue(destination);
  await page.getByRole("checkbox", { name: "Enable webhook" }).uncheck();
  await page.getByRole("button", { name: "Save webhook" }).click();
  await expect(row.getByText("Paused", { exact: true })).toBeVisible();

  await selectAction("Logs");
  const results = page.getByRole("dialog", { name: "Webhook delivery results" });
  try {
    await expect(results.getByRole("status")).toHaveText("Loading delivery results…");
  } finally {
    firstResultsResponse.resolve();
  }
  await expect(results.getByText("No deliveries yet.")).toHaveCount(2);
  const sendTest = results.getByRole("button", { name: "Send test" });
  await expect(sendTest).toBeDisabled();
  await expect(sendTest).toHaveAccessibleDescription("This webhook is paused. Enable it in Edit to send a test.");
  await results.getByRole("button", { name: "Close drawer" }).click();

  await selectAction("Edit");
  const urlField = page.getByLabel("Webhook URL");
  await expect(urlField).toHaveValue(destination);
  await urlField.fill("https://receiver.parcelis.dev/new-hook?token=example");
  const secretField = page.getByLabel("Signing secret (optional)");
  await expect(secretField).toHaveValue("");
  await page.getByRole("button", { name: "Generate secret" }).click();
  const generated = await secretField.inputValue();
  expect(generated).toMatch(/^[0-9a-f]{64}$/);
  await page.getByRole("checkbox", { name: "Enable webhook" }).check();
  await page.getByRole("button", { name: "Save webhook" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  expect(signingSecret).toBe(generated);
  expect(destination).toBe("https://receiver.parcelis.dev/new-hook?token=example");

  resultsFailed = true;
  hasProductionDelivery = true;
  await selectAction("Logs");
  await expect(results.getByText("Webhook delivery results could not be loaded.")).toBeVisible({ timeout: 15_000 });
  resultsFailed = false;
  await results.getByRole("button", { name: "Retry" }).click();
  await expect(results.getByText("Latest production delivery", { exact: true })).toBeVisible();
  await expect(results.getByText("Latest test delivery", { exact: true })).toBeVisible();
  await expect(results.getByText(/Delivered \(HTTP 204\)/)).toBeVisible();
  const refreshSettings = () => page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  const originalMaskedDestination = maskedDestination;
  maskedDestination = "https://updated.parcelis.dev/••••";
  await refreshSettings();
  await expect(page.getByText(maskedDestination, { exact: true })).toBeVisible();
  await expect(results).toBeVisible();
  await expect(sendTest).toBeEnabled();
  await sendTest.click();
  await expect(results.getByText(/Queued ·/)).toBeVisible();
  await expect(results.getByText(/Failed \(HTTP 403\)/)).toBeVisible({ timeout: 10_000 });
  await expect(results.getByText(/Delivered \(HTTP 204\)/)).toBeVisible();

  currentEndpointId = randomUUID();
  maskedDestination = "https://replacement.parcelis.dev/••••";
  await refreshSettings();
  await expect(page.getByText(maskedDestination, { exact: true })).toBeVisible();
  await expect(results).toBeHidden();

  currentEndpointId = endpointId;
  maskedDestination = originalMaskedDestination;
  await refreshSettings();
  await expect(row).toBeVisible();
  await expect(results).toBeHidden();

  await selectAction("Delete");
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByText("https://receiver.parcelis.dev/••••", { exact: true })).toBeVisible();
  await selectAction("Delete");
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete webhook", exact: true }).click();
  await expect(page.getByText("No webhook configured.")).toBeVisible();

  loadFailed = true;
  await page.goto("/settings/organization/general");
  await page.getByRole("link", { name: "Webhooks", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`${settingsPath}$`));
  await expect(page.getByRole("alert").filter({ hasText: "Webhook settings could not be loaded." })).toBeVisible({
    timeout: 15_000,
  });
  loadFailed = false;
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByRole("button", { name: "Create webhook" })).toBeVisible();
});
