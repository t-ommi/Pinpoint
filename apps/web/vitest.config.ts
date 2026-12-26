import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "src/**/*.test.tsx", "test/**/*.test.ts", "scripts/**/*.test.ts"],
    // Property tests run 100 cases of real crypto and route work, and `pnpm test` runs several
    // workspaces' worker pools at once. The 5 s default times out under that contention.
    testTimeout: 30000,
  },
});
