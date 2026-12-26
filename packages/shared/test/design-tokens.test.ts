import { describe, expect, it } from "vitest";
import {
  CATEGORIES,
  STATUSES,
  categoryColor,
  cssVariableDeclarations,
  logoSvgMarkup,
  statusColor,
  statusColorVar,
  tokens,
  tokensToCssVariables,
} from "../src";

describe("tokensToCssVariables", () => {
  it("names nested tokens in kebab case under the --pp prefix", () => {
    const vars = tokensToCssVariables();
    expect(vars["--pp-color-surface"]).toBe(tokens.color.surface);
    expect(vars["--pp-color-surface-muted"]).toBe(tokens.color.surfaceMuted);
    expect(vars["--pp-color-status-in-progress"]).toBe(tokens.color.status.inProgress);
    expect(vars["--pp-border-width"]).toBe("1px");
    expect(vars["--pp-font-size-2xl"]).toBe("30px");
    expect(Object.keys(vars).every((name) => /^--pp(-[a-z0-9]+)+$/.test(name))).toBe(true);
  });

  it("renders one declaration per variable", () => {
    const lines = cssVariableDeclarations("").split("\n");
    expect(lines).toHaveLength(Object.keys(tokensToCssVariables()).length);
    expect(lines[0]).toBe(`--pp-color-surface: ${tokens.color.surface};`);
  });

  it("defines a color for every Status and Category", () => {
    for (const status of STATUSES) {
      expect(statusColor(status)).toMatch(/^#[0-9a-f]{6}$/);
      expect(tokensToCssVariables()[statusColorVar(status).slice(4, -1)]).toBe(statusColor(status));
    }
    for (const category of CATEGORIES) expect(categoryColor(category)).toMatch(/^#[0-9a-f]{6}$/);
  });
});

describe("logoSvgMarkup", () => {
  it("draws the pin in the accent color with a white inner circle", () => {
    const svg = logoSvgMarkup();
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    expect(svg).toContain(`<path d="`);
    expect(svg).toContain(`fill="${tokens.color.accent}"`);
    expect(svg).toMatch(/<circle [^>]*fill="#ffffff"\/>/);
  });
});
