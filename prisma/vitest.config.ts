import { defineConfig } from "vitest/config";
// Unit tests for the pure seed data builders and the test database guard. No database is used;
// the integration suite in integration/ runs only through `pnpm test:db`.
export default defineConfig({
  test: {
    root: import.meta.dirname,
    include: ["**/*.test.ts"],
    exclude: ["integration/**", "**/node_modules/**"],
  },
});
