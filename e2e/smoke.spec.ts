import { expect, test } from "@playwright/test";

// Acceptance_Suite tests are added in task 18. This placeholder keeps the suite runnable.
test("app base URL is configured", () => {
  expect(process.env.E2E_APP_URL ?? "http://localhost:3000").toMatch(/^https?:\/\//);
});
