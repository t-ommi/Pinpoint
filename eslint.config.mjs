// Root ESLint flat config. Every workspace runs `eslint .`, and ESLint finds this file by
// walking up from the workspace directory, so all file globs here are relative to the repo root.
import js from "@eslint/js";
import nextPlugin from "@next/eslint-plugin-next";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/.next/**",
      "**/dist/**",
      "**/build/**",
      "**/coverage/**",
      "**/out/**",
      "**/next-env.d.ts",
      "apps/web/public/widget.js",
      "apps/web/src/generated/**",
      "playwright-report/**",
      "test-results/**",
      "ignore/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{ts,tsx,mts,cts,js,mjs}"],
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/consistent-type-imports": "error",
    },
  },
  // Config and script files run in Node.
  {
    files: ["**/*.config.{ts,mjs,js}", "scripts/**/*.ts", "e2e/**/*.ts", "prisma/**/*.ts"],
    languageOptions: { globals: { ...globals.node } },
  },
  // Browser code.
  {
    files: [
      "packages/annotation/**/*.ts",
      "apps/widget/**/*.ts",
      "apps/demo/**/*.ts",
      "apps/web/**/*.{ts,tsx}",
    ],
    languageOptions: { globals: { ...globals.browser } },
  },
  // Next.js app.
  {
    files: ["apps/web/**/*.{ts,tsx}"],
    ...nextPlugin.configs["core-web-vitals"],
  },
  {
    files: ["apps/web/**/*.{ts,tsx}"],
    plugins: { "react-hooks": reactHooks },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
    },
    languageOptions: { globals: { ...globals.node } },
  },
);
