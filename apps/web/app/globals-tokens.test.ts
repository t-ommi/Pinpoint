// The app stylesheet and favicon must match the shared design tokens and logo (Req 30.1 to 30.3, 30.5).
import { readFileSync } from "node:fs";
import { cssVariableDeclarations, logoSvgMarkup, tokensToCssVariables } from "@pinpoint/shared";
import { describe, expect, it } from "vitest";

const read = (relative: string) =>
  readFileSync(new URL(relative, import.meta.url), "utf8").replace(/\r\n/g, "\n");

function tokenBlock(css: string): Record<string, string> {
  const match = /\/\* design-tokens:start \*\/([\s\S]*?)\/\* design-tokens:end \*\//.exec(css);
  if (!match?.[1]) throw new Error("globals.css has no design-tokens block");
  const out: Record<string, string> = {};
  for (const line of match[1].split("\n")) {
    const declaration = /^\s*(--[\w-]+):\s*(.+);\s*$/.exec(line);
    if (declaration?.[1] && declaration[2]) out[declaration[1]] = declaration[2];
  }
  return out;
}

describe("globals.css design tokens", () => {
  const css = read("./globals.css");

  it("declares exactly tokensToCssVariables() in the design-tokens block", () => {
    expect(
      tokenBlock(css),
      `Replace the design-tokens block with:\n${cssVariableDeclarations()}`,
    ).toEqual(tokensToCssVariables());
  });

  it("refers only to defined --pp-* variables", () => {
    const defined = new Set(Object.keys(tokensToCssVariables()));
    const used = [...css.matchAll(/var\((--pp-[\w-]+)\)/g)].map((m) => m[1]);
    expect(used.length).toBeGreaterThan(0);
    expect(used.filter((name) => !defined.has(name!))).toEqual([]);
  });

  it("maps shadcn/ui colors to token variables instead of literal colors", () => {
    const shadcn = css.slice(css.indexOf("/* design-tokens:end */"));
    expect(shadcn).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
  });
});

describe("Pinpoint logo", () => {
  it("uses the shared logo as the favicon", () => {
    const logo = read("../../../packages/shared/assets/pinpoint-logo.svg");
    expect(logo).toBe(logoSvgMarkup());
    expect(read("./icon.svg")).toBe(logo);
  });
});
