// Static checks for the Dashboard focus indicator and narrow layouts (Req 29.4, 29.7). The
// Playwright layout check at 360 to 1920 px is part of the Acceptance_Suite.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { CONTRAST_PAIRS, MIN_CONTRAST, tokens } from "@pinpoint/shared";
import { describe, expect, it } from "vitest";

const appDir = fileURLToPath(new URL(".", import.meta.url));
const webDir = join(appDir, "..");
const read = (path: string) => readFileSync(path, "utf8").replace(/\r\n/g, "\n");

/** Every non-test .tsx source file of the Pinpoint_App UI. */
function sources(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name.endsWith(".tsx") && !name.includes(".test.") && !name.includes("Name clash")) {
        out.push(path);
      }
    }
  };
  walk(appDir);
  walk(join(webDir, "src", "components"));
  return out;
}

describe("focus indicator", () => {
  it("draws one 2 px :focus-visible outline from the focus tokens", () => {
    expect(tokens.focusRing.width).toBe("2px");
    const css = read(join(appDir, "globals.css"));
    const rule = /(?:^|\n)\s*:focus-visible\s*\{([^}]*)\}/.exec(css);
    expect(rule?.[1]).toContain("outline: var(--pp-focus-ring-width) solid var(--pp-color-focus);");
    expect(rule?.[1]).toContain("outline-offset: var(--pp-focus-ring-offset);");
    expect(css).not.toMatch(/outline-ring\/\d+/);
  });

  it("is listed as a 3:1 control pair on both surfaces", () => {
    const focus = CONTRAST_PAIRS.filter(
      (p) => p.foreground === tokens.color.focus && p.name.startsWith("focus ring"),
    );
    expect(focus.map((p) => p.background).sort()).toEqual(
      [tokens.color.surface, tokens.color.surfaceMuted].sort(),
    );
    for (const pair of focus) expect(MIN_CONTRAST[pair.kind]).toBe(3);
  });

  it("is not removed or replaced by a component", () => {
    const offenders = sources().flatMap((path) => {
      const text = read(path);
      return /\boutline-none\b|\bfocus(?:-visible)?:ring-|\bring-ring\b/.test(text)
        ? [relative(webDir, path)]
        : [];
    });
    expect(offenders).toEqual([]);
  });
});

describe("narrow layouts", () => {
  it("lets the Dashboard header wrap and the main area shrink", () => {
    const layout = read(join(appDir, "(dashboard)", "layout.tsx"));
    const nav = /<nav className="([^"]+)"/.exec(layout)?.[1] ?? "";
    expect(nav.split(" ")).toContain("flex-wrap");
    const main = /<main className="([^"]+)"/.exec(layout)?.[1] ?? "";
    expect(main.split(" ")).toEqual(expect.arrayContaining(["min-w-0", "p-4"]));
  });

  it("wraps or truncates every rendered URL", () => {
    const urlChild = /<(\w+)\b([^<>]*)>\s*\{[\w.?]*(?:canonicalUrl|baseUrl|currentUrl)\}\s*</g;
    let count = 0;
    for (const path of sources()) {
      for (const match of read(path).matchAll(urlChild)) {
        count += 1;
        const className = /className="([^"]*)"/.exec(match[2]!)?.[1] ?? "";
        expect(className, `${relative(webDir, path)}: ${match[0]}`).toMatch(
          /\b(break-all|truncate|wrap-anywhere)\b/,
        );
      }
    }
    expect(count).toBeGreaterThan(0);
  });
});
