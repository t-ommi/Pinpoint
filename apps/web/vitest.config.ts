import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  // tsconfig keeps JSX for Next.js ("preserve"); tests need it compiled to React's runtime.
  esbuild: { jsx: "automatic" },
  test: {
    // Component tests opt in to jsdom with a `@vitest-environment jsdom` comment.
    environment: "node",
    // Polyfills jsdom's missing <dialog> showModal()/close(); a no-op in the node environment.
    setupFiles: ["./test/setup.ts"],
    include: [
      "src/**/*.test.ts",
      "src/**/*.test.tsx",
      "app/**/*.test.ts",
      "app/**/*.test.tsx",
      "test/**/*.test.ts",
      "scripts/**/*.test.ts",
    ],
    // Property tests run 100 cases of real crypto and route work, and `pnpm test` runs several
    // workspaces' worker pools at once. The 5 s default times out under that contention.
    testTimeout: 30000,
    // next-auth imports `next/server` without a file extension, which Node's ESM resolver
    // rejects. Inlining it lets Vite resolve the import (used by auth-behavior.test.ts).
    server: { deps: { inline: ["next-auth"] } },
  },
});
