import { defineConfig, devices } from "@playwright/test";

const appUrl = process.env.E2E_APP_URL ?? "http://localhost:3000";
const demoUrl = process.env.E2E_DEMO_URL ?? "http://localhost:5173";

export const e2eUrls = { appUrl, demoUrl } as const;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL: appUrl,
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
});
