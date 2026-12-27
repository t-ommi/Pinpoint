// Checks the Vercel deployment configuration files (Req 2.3, 2.6, 33.9, 33.10, 34.11, 34.12).
// See docs/deployment.md for the project settings these files rely on.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { checkNoDomains } from "./check-no-domains";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

type HeaderRule = { source: string; headers: { key: string; value: string }[] };
type VercelJson = {
  framework?: string;
  buildCommand?: string;
  outputDirectory?: string;
  headers?: HeaderRule[];
};

function readVercelJson(app: string): VercelJson {
  return JSON.parse(readFileSync(resolve(ROOT, "apps", app, "vercel.json"), "utf8")) as VercelJson;
}

describe("apps/web/vercel.json", () => {
  const config = readVercelJson("web");
  const steps = (config.buildCommand ?? "").split("&&").map((step) => step.trim());

  it("is a Next.js project", () => {
    expect(config.framework).toBe("nextjs");
  });

  it("applies migrations through DIRECT_URL before building, so a failed migration stops the release", () => {
    const migrate = steps.findIndex((step) => step === "pnpm --workspace-root run db:deploy");
    const build = steps.findIndex((step) => step === "pnpm --filter @pinpoint/web build");
    expect(migrate).toBeGreaterThan(0);
    expect(build).toBeGreaterThan(migrate);
    // `&&` only: any failing step fails the build and Vercel keeps the previous deployment.
    expect(config.buildCommand).not.toMatch(/;|\|\|/);
  });

  it("prefers the Neon integration's per-branch direct URL for DIRECT_URL", () => {
    expect(steps[0]).toBe('export DIRECT_URL="${DATABASE_URL_UNPOOLED:-$DIRECT_URL}"');
  });

  it("uses the root db:deploy script, which runs prisma migrate deploy", () => {
    const pkg = JSON.parse(readFileSync(resolve(ROOT, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts["db:deploy"]).toBe("prisma migrate deploy");
  });
});

describe("apps/demo/vercel.json", () => {
  const config = readVercelJson("demo");
  const all = (config.headers ?? []).find((rule) => rule.source === "/(.*)");
  const header = (key: string) =>
    all?.headers.find((h) => h.key.toLowerCase() === key.toLowerCase())?.value;

  it("builds the Vite site into dist", () => {
    expect(config.framework).toBe("vite");
    expect(config.outputDirectory).toBe("dist");
  });

  it("lets its own origin and one https App origin frame every page", () => {
    expect(header("Content-Security-Policy")).toMatch(/^frame-ancestors 'self' https:\/\/[^\s/]+$/);
  });

  it("sends no X-Frame-Options, which would block the Review_Workspace iframe", () => {
    expect(header("X-Frame-Options")).toBeUndefined();
    expect(header("X-Content-Type-Options")).toBe("nosniff");
  });
});

describe("check-no-domains on this repository", () => {
  it("finds no hard-coded deployment domain in source files", () => {
    expect(checkNoDomains(ROOT)).toEqual([]);
  });
});
