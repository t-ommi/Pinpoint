// Browser checks for platform behavior the annotation package relies on (annotation-tools design,
// "Research notes"). They load a static test page with the real package code bundled by esbuild,
// so they need no Pinpoint_App or Demo_Site server. Run from the repository root:
//
//   pnpm exec playwright test -c packages/annotation/browser/playwright.config.ts
//
// Add `--project=chromium` (or firefox, webkit) to run only the browsers that are installed.
import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.ts",
  fullyParallel: false,
  reporter: "list",
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
  ],
});
