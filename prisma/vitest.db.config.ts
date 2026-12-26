import path from "node:path";
import { defineConfig } from "vitest/config";
// Database integration suite (`pnpm test:db`). Runs only against TEST_DATABASE_URL, after the
// global setup has checked it differs from DATABASE_URL and DIRECT_URL. Files run one at a
// time because they share and truncate the same database.
//
// It covers prisma/integration (schema, migrations, seed) and apps/web/integration (route
// handlers and services on the test database). The `@` alias matches apps/web/vitest.config.ts.
// `pnpm test` never picks these files up: neither the prisma nor the apps/web unit config
// includes them.
const ROOT = path.resolve(import.meta.dirname, "..");

export default defineConfig({
  resolve: {
    alias: {
      "@": path.join(ROOT, "apps/web/src"),
    },
  },
  test: {
    root: ROOT,
    environment: "node",
    include: ["prisma/integration/**/*.test.ts", "apps/web/integration/**/*.test.ts"],
    globalSetup: ["prisma/integration/global-setup.ts"],
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
