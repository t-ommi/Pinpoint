// The shadow root stylesheet uses only design-token colors, border widths and font sizes (Req 30.7).
import { STATUSES, tokensToCssVariables } from "@pinpoint/shared";
import { describe, expect, it } from "vitest";
import {
  BASE_STYLES,
  COMPOSER_CLASS,
  NOTICE_CLASS,
  PANEL_CLASS,
  PIN_CLASS,
  REATTACH_INDICATOR_CLASS,
} from "../src/styles";

const variables = tokensToCssVariables();

/** The stylesheet with the :host token declarations removed, so only the rules remain. */
const rules = BASE_STYLES.split("\n")
  .filter((line) => !/^\s*--pp-[\w-]+:/.test(line))
  .join("\n");

describe("annotation stylesheet", () => {
  it("declares every design token on :host", () => {
    for (const [name, value] of Object.entries(variables)) {
      expect(BASE_STYLES).toContain(`${name}: ${value};`);
    }
  });

  it("uses no literal colors and only defined token variables", () => {
    expect(rules).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
    expect(rules).not.toMatch(/:\s*(white|black)\b/i);
    const used = [...rules.matchAll(/var\((--[\w-]+)\)/g)].map((m) => m[1]!);
    expect(used.filter((name) => !(name in variables))).toEqual([]);
  });

  it("takes every font size and border width from the tokens", () => {
    const fontSizes = [...rules.matchAll(/font-size:\s*([^;]+);/g)].map((m) => m[1]!.trim());
    expect(fontSizes.length).toBeGreaterThan(0);
    for (const size of fontSizes) expect(size).toMatch(/^var\(--pp-font-size-[\w-]+\)$/);
    expect(rules).not.toMatch(/\bfont:/);
    const borders = [...rules.matchAll(/(?:^|[\s{;])border:\s*([^;]+);/g)].map((m) => m[1]!);
    expect(borders.length).toBeGreaterThan(0);
    for (const border of borders) expect(border).toMatch(/^var\(--pp-border-width\) solid var\(/);
  });

  it("sets the font family on each top-level element, so host page rules on :host do not leak in", () => {
    // Host page styles that match the host element override :host rules, so inheriting the
    // font from :host alone gives the host page's font.
    for (const cls of [
      COMPOSER_CLASS,
      NOTICE_CLASS,
      PANEL_CLASS,
      PIN_CLASS,
      REATTACH_INDICATOR_CLASS,
    ]) {
      const block = new RegExp(`\\.${cls} \\{([^}]*)\\}`).exec(rules);
      expect(block, cls).not.toBeNull();
      expect(block![1], cls).toContain("font-family: var(--pp-font-family-sans);");
    }
  });
  it("gives each Status its own Pin color variable", () => {
    for (const status of STATUSES) {
      expect(rules).toContain(`.${PIN_CLASS}[data-status="${status}"] { background: var(--pp-`);
    }
  });
});
