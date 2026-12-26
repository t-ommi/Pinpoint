// Unit tests for scripts/check-no-domains.ts and scripts/check-no-duplicates.ts
// (Req 1.5, 1.6, 2.6, 32.4).
//
// Fixture repositories are written to a temp directory and the scripts are run as child
// processes against them, so exit codes and printed output are checked end to end.
// Forbidden strings are assembled at runtime so this file never trips the checks it tests.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));
const TSX_CLI = resolve(SCRIPTS_DIR, "../node_modules/tsx/dist/cli.mjs");

const PROD_DOMAIN = ["pinpoint", "t-cheung", "com"].join(".");
const DEMO_DOMAIN = ["pinpoint-demo", "vercel", "app"].join(".");
const q = (label: string): string => `"${label}"`;
const IN_PROGRESS = q("In " + "progress");
const ACCESSIBILITY = q("Access" + "ibility");

const tempRoots: string[] = [];

function makeRepo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "pinpoint-check-"));
  tempRoots.push(root);
  for (const [file, content] of Object.entries(files)) {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  return root;
}

function runCheck(script: string, root: string): { status: number | null; output: string } {
  const result = spawnSync(process.execPath, [TSX_CLI, join(SCRIPTS_DIR, script)], {
    cwd: root,
    encoding: "utf8",
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

afterEach(() => {
  while (tempRoots.length) rmSync(tempRoots.pop()!, { recursive: true, force: true });
});

describe("check-no-domains", () => {
  it("exits 0 on a clean repository", () => {
    const root = makeRepo({
      "apps/web/src/config.ts": "export const origin = process.env.APP_ORIGIN;\n",
    });
    const { status, output } = runCheck("check-no-domains.ts", root);
    expect(status).toBe(0);
    expect(output).toContain("check-no-domains: OK");
  });

  it("exits non-zero and names file and line for the production domain", () => {
    const root = makeRepo({
      "apps/web/src/config.ts": `// config\nexport const origin = "https://${PROD_DOMAIN}";\n`,
    });
    const { status, output } = runCheck("check-no-domains.ts", root);
    expect(status).not.toBe(0);
    expect(output).toContain("apps/web/src/config.ts:2:");
    expect(output).toContain(PROD_DOMAIN);
  });

  it("exits non-zero and names file and line for the demo domain", () => {
    const root = makeRepo({
      "apps/widget/src/main.ts": `const a = 1;\nconst b = 2;\nfetch("https://${DEMO_DOMAIN}/api");\n`,
    });
    const { status, output } = runCheck("check-no-domains.ts", root);
    expect(status).not.toBe(0);
    expect(output).toContain("apps/widget/src/main.ts:3:");
    expect(output).toContain(DEMO_DOMAIN);
  });

  it("ignores environment files, deployment configuration and test fixtures", () => {
    const root = makeRepo({
      ".env": `APP_ORIGIN=https://${PROD_DOMAIN}\n`,
      "vercel.json": `{ "alias": "${DEMO_DOMAIN}" }\n`,
      "e2e/fixtures/page.ts": `export const url = "https://${PROD_DOMAIN}";\n`,
    });
    expect(runCheck("check-no-domains.ts", root).status).toBe(0);
  });
});

describe("check-no-duplicates", () => {
  it("exits 0 on a clean repository", () => {
    const root = makeRepo({
      "apps/web/src/status.ts": 'import { STATUSES } from "@pinpoint/shared";\n',
    });
    const { status, output } = runCheck("check-no-duplicates.ts", root);
    expect(status).toBe(0);
    expect(output).toContain("check-no-duplicates: OK");
  });

  it("exits non-zero and names file and line for a duplicated Status list", () => {
    const root = makeRepo({
      "apps/web/src/status.ts": `export const statuses = [\n  "New",\n  ${IN_PROGRESS},\n];\n`,
    });
    const { status, output } = runCheck("check-no-duplicates.ts", root);
    expect(status).not.toBe(0);
    expect(output).toContain("apps/web/src/status.ts:3:");
  });

  it("exits non-zero and names file and line for a duplicated Category list", () => {
    const root = makeRepo({
      "apps/widget/src/categories.ts": `export const categories = [${ACCESSIBILITY}];\n`,
    });
    const { status, output } = runCheck("check-no-duplicates.ts", root);
    expect(status).not.toBe(0);
    expect(output).toContain("apps/widget/src/categories.ts:1:");
  });

  it("allows the lists inside packages/shared and in test fixtures", () => {
    const root = makeRepo({
      "packages/shared/src/status.ts": `export const statuses = [${IN_PROGRESS}];\n`,
      "apps/web/test/fixtures/data.ts": `export const c = [${ACCESSIBILITY}];\n`,
    });
    expect(runCheck("check-no-duplicates.ts", root).status).toBe(0);
  });
});
