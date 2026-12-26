import { defineConfig } from "vitest/config";
// Database integration suite (`pnpm test:db`). Runs only against TEST_DATABASE_URL, after the
// global setup has checked it differs from DATABASE_URL and DIRECT_URL. Files run one at a
// time because they share and truncate the same database.
export default defineConfig({
  test: {
    root: import.meta.dirname,
    include: ["integration/**/*.test.ts"],
    globalSetup: ["integration/global-setup.ts"],
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
