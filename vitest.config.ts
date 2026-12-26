import { defineConfig } from "vitest/config";

// Root config: tests for the repository static checks in scripts/.
export default defineConfig({
  test: {
    include: ["scripts/**/*.test.ts"],
    testTimeout: 30000,
  },
});
