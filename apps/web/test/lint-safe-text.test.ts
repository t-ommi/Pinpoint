// @vitest-environment node
// Req 19.8, 31.6: the root ESLint config reports every `dangerouslySetInnerHTML` and HTML string
// sink in apps/web with its line, and leaves text APIs alone.
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

function toPath(url: URL): string {
  // file:///D:/x -> D:/x on Windows, /x elsewhere.
  return decodeURIComponent(url.pathname).replace(/^\/([A-Za-z]:)/, "$1");
}

// cwd is apps/web so the Next.js rules find its app directory; ESLint still uses the root config.
const webRoot = toPath(new URL("../", import.meta.url));
const fixturePath = toPath(new URL("./fixtures/forbidden-html.tsx", import.meta.url));

describe("apps/web safe-text lint rules", () => {
  it("reports each HTML sink in the fixture at its line", async () => {
    // `ignore: false` because the fixture directory is excluded from the normal lint run.
    const eslint = new ESLint({ cwd: webRoot, ignore: false });
    const [result] = await eslint.lintFiles([fixturePath]);
    expect(result).toBeDefined();
    expect(result!.fatalErrorCount).toBe(0);
    expect(result!.source).toBeDefined();

    const expected = result!.source!.split(/\r?\n/).flatMap((text, index) => {
      const match = /\/\/ expect: ([\w-]+)\s*$/.exec(text);
      return match ? [`${index + 1} ${match[1]}`] : [];
    });
    const restricted = result!.messages.filter((m) => m.ruleId === "no-restricted-syntax");
    const reported = restricted.map((m) => `${m.line} ${m.ruleId}`);

    expect(expected.length).toBe(10);
    expect([...new Set(reported)].sort()).toEqual([...expected].sort());
    for (const m of restricted) expect(m.severity).toBe(2);
  });

  it("bans dangerouslySetInnerHTML in test files too, but not innerHTML reads", async () => {
    const eslint = new ESLint({ cwd: webRoot });
    const code = [
      'import { render } from "@testing-library/react";',
      "const { container } = render(<div dangerouslySetInnerHTML={{ __html: '' }} />);",
      "export const markup = container.innerHTML;",
      "",
    ].join("\n");
    const [result] = await eslint.lintText(code, {
      filePath: `${webRoot}src/components/example.test.tsx`,
    });
    const lines = result!.messages
      .filter((m) => m.ruleId === "no-restricted-syntax")
      .map((m) => m.line);
    expect(lines).toEqual([2]);
  });
});
