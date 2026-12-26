import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    // Property tests run at least 100 jsdom cases, and `pnpm test` runs several workspaces'
    // worker pools at once. The 5 s default times out under that contention.
    testTimeout: 30000,
  },
});
