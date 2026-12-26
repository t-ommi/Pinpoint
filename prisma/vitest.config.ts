import { defineConfig } from "vitest/config";
// Unit tests for the pure seed data builders. No database is used.
export default defineConfig({
  test: {
    root: import.meta.dirname,
    include: ["**/*.test.ts"],
  },
});
