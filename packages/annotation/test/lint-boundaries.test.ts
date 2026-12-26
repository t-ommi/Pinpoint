// @vitest-environment node
// Req 32.1 to 32.3: the root ESLint config reports every forbidden import, global, property and
// HTML sink in packages/annotation with its line.
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const BOUNDARY_RULES = new Set([
  "no-restricted-globals",
  "no-restricted-properties",
  "no-restricted-syntax",
  "no-restricted-imports",
]);

function toPath(url: URL): string {
  // file:///D:/x -> D:/x on Windows, /x elsewhere.
  return decodeURIComponent(url.pathname).replace(/^\/([A-Za-z]:)/, "$1");
}

const repoRoot = toPath(new URL("../../../", import.meta.url));
const fixturePath = toPath(new URL("./fixtures/forbidden-uses.ts", import.meta.url));

describe("annotation package lint boundaries", () => {
  it("reports each forbidden use in the fixture at its line", async () => {
    // `ignore: false` because the fixture directory is excluded from the normal lint run.
    const eslint = new ESLint({ cwd: repoRoot, ignore: false });
    const [result] = await eslint.lintFiles([fixturePath]);
    expect(result).toBeDefined();
    expect(result!.fatalErrorCount).toBe(0);
    expect(result!.source).toBeDefined();

    const expected = result!.source!.split(/\r?\n/).flatMap((text, index) => {
      const match = /\/\/ expect: ([\w-]+)\s*$/.exec(text);
      return match ? [`${index + 1} ${match[1]}`] : [];
    });
    const reported = result!.messages
      .filter((m) => m.ruleId !== null && BOUNDARY_RULES.has(m.ruleId))
      .map((m) => `${m.line} ${m.ruleId}`);

    expect(expected.length).toBe(26);
    expect([...new Set(reported)].sort()).toEqual([...expected].sort());
    for (const m of result!.messages.filter((m) => BOUNDARY_RULES.has(m.ruleId ?? ""))) {
      expect(m.severity).toBe(2);
    }
  });
});
