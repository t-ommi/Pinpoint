import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { defineConfig, devices, type PlaywrightTestConfig } from "@playwright/test";

// Only the E2E_* base URLs are read from the root .env; the shell environment wins. Secrets in
// that file stay out of the Playwright process (the token minter loads them itself).
if (existsSync(".env")) {
  const fileEnv = parseEnv(readFileSync(".env", "utf8"));
  for (const name of ["E2E_APP_URL", "E2E_DEMO_URL"]) {
    const value = fileEnv[name];
    if (process.env[name] === undefined && value) process.env[name] = value;
  }
}

const appUrl = process.env.E2E_APP_URL ?? "http://localhost:3000";
const demoUrl = process.env.E2E_DEMO_URL ?? "http://localhost:5173";

export const e2eUrls = { appUrl, demoUrl } as const;

const isLocal = (url: string) => ["localhost", "127.0.0.1"].includes(new URL(url).hostname);

// Local runs start the Pinpoint_App and the Demo_Site, or reuse servers already running.
// Deployed runs (Req 34.13) start nothing. NODE_ENV is cleared so a shell value such as
// "development" does not leak into Next.js.
const webServer: PlaywrightTestConfig["webServer"] = [
  ...(isLocal(appUrl)
    ? [
        {
          command: "pnpm --filter @pinpoint/web dev",
          url: new URL("/widget.js", appUrl).href,
          reuseExistingServer: !process.env.CI,
          timeout: 180_000,
          env: { NODE_ENV: "" },
        },
      ]
    : []),
  ...(isLocal(demoUrl)
    ? [
        {
          command: "pnpm --filter @pinpoint/demo dev",
          url: demoUrl,
          reuseExistingServer: !process.env.CI,
          timeout: 60_000,
        },
      ]
    : []),
];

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
  webServer,
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
      grepInvert: /@perf/,
    },
    // Timing tests (tag `@perf`) measure long tasks under CPU throttling, so other workers and
    // dev server compiles on the same machine make them fail. `pnpm test:e2e:perf` runs them on
    // their own with one worker, after the rest of the suite.
    {
      name: "chromium-perf",
      use: { ...devices["Desktop Chrome"] },
      grep: /@perf/,
      outputDir: "test-results/perf",
    },
  ],
});
