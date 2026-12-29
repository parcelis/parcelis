import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/bug-repro",
  workers: 1,
  retries: 0,
  forbidOnly: true,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    ...devices["Desktop Chrome"],
    baseURL: "http://localhost:30000",
    serviceWorkers: "block",
    trace: "on",
    screenshot: "only-on-failure",
    acceptDownloads: false,
  },
});
