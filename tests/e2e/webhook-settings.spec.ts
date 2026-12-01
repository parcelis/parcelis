import { randomUUID } from "node:crypto";
import { expect, test } from "./fixtures/authenticated";

const settingsPath = "/settings/organization/webhooks";
const selectedEvent = "maintenance.ticket.created";

test("manages webhooks and inspects, filters, and resends delivery attempts", async ({ page }) => {
  test.setTimeout(60_000);
  const endpointId = randomUUID();
  const createdAt = "2026-11-28T12:00:00Z";
  const productionEventId = randomUUID();
  const testEventId = randomUUID();
  const productionAttempt = {
    id: randomUUID(),
    number: 1,
    status: "sent",
    createdAt,
    startedAt: createdAt,
    finishedAt: createdAt,
    durationMs: 10,
    httpStatus: 204,
    error: null,
    delivery: { id: productionEventId, eventType: selectedEvent, kind: "production" },
  };
  const testAttempt = {
    ...productionAttempt,
    id: randomUUID(),
    status: "failed",
    httpStatus: 403,
    error: "http_error",
    delivery: { id: testEventId, eventType: selectedEvent, kind: "test" },
  };
  const nextCursor = { createdAt, id: productionAttempt.id };
  let configured = false;
  let enabled = true;
  let testRequested = false;
  let signingSecret: string | undefined;
  let destination = "https://receiver.parcelis.dev/private-hook?token=example";
  let loadFailed = false;
  let historyFailed = false;
  let hasProductionDelivery = false;
  let productionDetailReads = 0;
  let testResent = false;
  let createAttempts = 0;
  const retryCreateResponse = Promise.withResolvers<void>();
  const firstHistoryResponse = Promise.withResolvers<void>();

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
        if ((procedure === "get" && loadFailed) || (procedure === "history" && historyFailed)) {
          return {
            error: { message: "Unavailable", code: -32603, data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500 } },
          };
        }
        switch (procedure) {
          case "get":
            if (configured)
              data = {
                id: endpointId,
                maskedDestination: "https://receiver.parcelis.dev/••••",
                eventTypes: [selectedEvent],
                enabled,
                createdAt,
              };
            break;
          case "history": {
            expect(input.endpointId).toBe(endpointId);
            await firstHistoryResponse.promise;
            const all = [
              ...(hasProductionDelivery ? [productionAttempt] : []),
              ...(testRequested && !testResent ? [testAttempt] : []),
            ].filter(
              (attempt) =>
                (!input.search || attempt.delivery.id.includes(input.search)) &&
                (!input.eventType || input.eventType === attempt.delivery.eventType) &&
                (input.outcome === "all" || attempt.status === (input.outcome === "success" ? "sent" : "failed")),
            );
            if (input.cursor) expect(input.cursor).toEqual(nextCursor);
            data = {
              items: input.cursor ? all.slice(1) : all.slice(0, 1),
              nextCursor: !input.cursor && all.length > 1 ? nextCursor : null,
            };
            break;
          }
          case "attempt":
            expect(input.endpointId).toBe(endpointId);
            if (input.attemptId === productionAttempt.id) {
              const status = ["queued", "sending"][productionDetailReads++] ?? productionAttempt.status;
              data = {
                ...productionAttempt,
                status,
                httpStatus: status === "sent" ? productionAttempt.httpStatus : null,
                canResend: false,
                sample: null,
              };
            } else {
              expect(input.attemptId).toBe(testAttempt.id);
              data = {
                ...testAttempt,
                canResend: true,
                sample: { test: true, data: { title: "Example maintenance ticket" } },
              };
            }
            break;
          case "resend":
            expect(input).toEqual({ endpointId, deliveryId: testEventId });
            testResent = true;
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
  try {
    await expect(page.getByRole("heading", { name: "Webhook logs" })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`${settingsPath}/logs$`));
    await expect(page.getByText("Loading webhook deliveries…")).toBeVisible();
  } finally {
    firstHistoryResponse.resolve();
  }
  await expect(page.getByText("No delivery attempts match these filters in the last 24 hours.")).toBeVisible();
  const sendTest = page.getByRole("button", { name: "Send test" });
  await expect(sendTest).toBeDisabled();
  await expect(sendTest).toHaveAccessibleDescription("Enable this webhook in Edit to send a test.");
  await expect(page.getByText(destination, { exact: true })).toHaveCount(0);

  await page.getByRole("button", { name: "Edit", exact: true }).click();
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

  await page.getByRole("link", { name: "Webhooks", exact: true }).last().click();
  historyFailed = true;
  hasProductionDelivery = true;
  await selectAction("Logs");
  await expect(page.getByText("Webhook deliveries could not be loaded.")).toBeVisible({ timeout: 15_000 });
  historyFailed = false;
  await page.getByRole("button", { name: "Retry" }).click();
  const attempts = page.getByRole("table", { name: "Webhook delivery attempts" });
  await expect(attempts.getByRole("columnheader")).toHaveText(["Status", "Event", "Sent", "Actions"]);
  await expect(attempts.getByText(productionEventId)).toBeVisible();
  await expect(attempts.getByText("Delivered · 204", { exact: true })).toBeVisible();
  await expect(page.getByText("Latest production", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Latest test", { exact: true })).toHaveCount(0);
  await attempts.getByRole("button", { name: `Details for attempt 1 of event ${productionEventId}` }).click();
  const detail = page.getByRole("dialog", { name: "Delivery attempt" });
  await expect(detail.locator("dd").getByText("Queued", { exact: true })).toBeVisible();
  await expect(detail.getByText("Sending", { exact: true })).toBeVisible();
  await expect(detail.getByText("Delivered · 204", { exact: true })).toBeVisible();
  await expect(page.waitForRequest("**/trpc/*webhookSettings.attempt*", { timeout: 2_500 })).rejects.toThrow(/Timeout/);
  expect(productionDetailReads).toBe(3);
  await expect(detail.getByText("HTTPS POST · application/json")).toBeVisible();
  await expect(detail.getByText("Synthetic test payload")).toHaveCount(0);
  await detail.getByRole("button", { name: "Close", exact: true }).click();
  await expect(sendTest).toBeEnabled();
  await sendTest.click();
  await expect(page.getByText("Test delivery queued.", { exact: true })).toBeVisible();
  const pages = page.getByRole("navigation", { name: "Delivery history pages" });
  await pages.getByRole("button", { name: "Next", exact: true }).click();
  await expect(attempts.getByText(testEventId)).toBeVisible();
  await pages.getByRole("button", { name: "Previous", exact: true }).click();
  await expect(attempts.getByText(productionEventId)).toBeVisible();
  await page.getByLabel("Event", { exact: true }).selectOption(selectedEvent);
  await page.getByRole("radio", { name: "Failed", exact: true }).click();
  await expect(attempts.getByText(testEventId)).toBeVisible();
  await expect(attempts.getByText(productionEventId)).toHaveCount(0);
  await page.getByRole("searchbox", { name: "Search by ID" }).fill(testEventId);
  await page.getByRole("button", { name: "Search" }).click();
  await expect(attempts.getByText(testEventId)).toBeVisible();
  await attempts.getByRole("button", { name: `Details for attempt 1 of event ${testEventId}` }).click();
  await expect(detail.getByText("Synthetic test payload")).toBeVisible();
  await expect(detail.getByText(/Example maintenance ticket/)).toBeVisible();
  await detail.getByRole("button", { name: "Resend delivery" }).click();
  await expect(detail).toBeHidden();
  expect(testResent).toBe(true);
  await page.getByRole("link", { name: "Webhooks", exact: true }).last().click();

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
