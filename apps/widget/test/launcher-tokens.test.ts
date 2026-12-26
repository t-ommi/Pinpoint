// The launcher shows the shared logo and is styled only with design tokens (Req 30.2, 30.4, 30.7).
import { PINPOINT_LOGO, tokensToCssVariables } from "@pinpoint/shared";
import { afterEach, describe, expect, it } from "vitest";
import { LAUNCHER_STYLES, createLauncher, type Launcher } from "../src/launcher";

let launcher: Launcher | null = null;
afterEach(() => {
  launcher?.destroy();
  launcher = null;
});

describe("launcher branding", () => {
  it("renders the shared Pinpoint logo inside the button", () => {
    launcher = createLauncher({ doc: document, onSignIn: () => {}, onToggleReview: () => {} });
    const svg = launcher.button.querySelector("svg");
    expect(svg).not.toBeNull();
    expect(svg!.getAttribute("viewBox")).toBe(PINPOINT_LOGO.viewBox);
    expect(svg!.getAttribute("aria-hidden")).toBe("true");
    const shapes = [...svg!.children];
    expect(shapes.map((node) => node.localName)).toEqual(PINPOINT_LOGO.shapes.map((s) => s.tag));
    PINPOINT_LOGO.shapes.forEach((shape, i) => {
      for (const [name, value] of Object.entries(shape.attributes)) {
        expect(shapes[i]!.getAttribute(name)).toBe(value);
      }
    });
  });

  it("uses only token colors, border widths and font sizes", () => {
    const variables = tokensToCssVariables();
    for (const [name, value] of Object.entries(variables)) {
      expect(LAUNCHER_STYLES).toContain(`${name}: ${value};`);
    }
    const rules = LAUNCHER_STYLES.split("\n")
      .filter((line) => !/^\s*--pp-[\w-]+:/.test(line))
      .join("\n");
    expect(rules).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|\bfont:/i);
    const used = [...rules.matchAll(/var\((--[\w-]+)\)/g)].map((m) => m[1]!);
    expect(used.filter((name) => !(name in variables))).toEqual([]);
    for (const m of rules.matchAll(/font-size:\s*([^;]+);/g)) {
      expect(m[1]!.trim()).toMatch(/^var\(--pp-font-size-[\w-]+\)$/);
    }
  });
});
