// Accessibility checks on the design tokens (Req 29.6, 30.1, 30.6). The contrast math is written
// here from the WCAG 2.x definitions rather than imported, so a bug in shared code cannot hide a
// failing pair.
import { describe, expect, it } from "vitest";
import {
  CATEGORIES,
  CONTRAST_PAIRS,
  MIN_CONTRAST,
  PRIORITIES,
  STATUSES,
  categoryColor,
  priorityColor,
  statusColor,
  tokens,
} from "../src";

/** Parses `#rrggbb` into 0-255 channels; anything else is a test failure. */
function parseHex(color: string): [number, number, number] {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  if (!match) throw new Error(`not an opaque #rrggbb color: ${color}`);
  return [parseInt(match[1]!, 16), parseInt(match[2]!, 16), parseInt(match[3]!, 16)];
}

/** WCAG 2.x relative luminance with sRGB linearization. */
function relativeLuminance(color: string): number {
  const [r, g, b] = parseHex(color).map((channel) => {
    const s = channel / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x) as [
    number,
    number,
  ];
  return (hi + 0.05) / (lo + 0.05);
}

/** Every string color token as [dotted path, value], so newly added tokens show up here. */
function colorTokenEntries(): [string, string][] {
  const out: [string, string][] = [];
  const walk = (node: object, path: string[]) => {
    for (const [key, value] of Object.entries(node)) {
      if (typeof value === "string") out.push([[...path, key].join("."), value]);
      else if (typeof value === "object" && value !== null) walk(value, [...path, key]);
    }
  };
  walk(tokens.color, ["color"]);
  return out;
}

/**
 * Color tokens with no contrast requirement: decorative borders (WCAG 1.4.11 exempts borders that
 * do not identify a control) and translucent fills and shadows drawn behind other content. Any
 * other color token must take part in at least one CONTRAST_PAIRS entry.
 */
const EXEMPT_COLOR_TOKENS = new Set(["color.border", "color.highlightFill", "color.shadow"]);

const c = tokens.color;

function hasPair(kind: keyof typeof MIN_CONTRAST, foreground: string, background: string) {
  return CONTRAST_PAIRS.some(
    (pair) =>
      pair.kind === kind &&
      pair.foreground.toLowerCase() === foreground.toLowerCase() &&
      pair.background.toLowerCase() === background.toLowerCase(),
  );
}

describe("contrast implementation", () => {
  it("matches the WCAG reference values", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrastRatio("#ffffff", "#ffffff")).toBe(1);
    // #767676 on white is the well-known 4.54:1 minimum gray.
    expect(contrastRatio("#767676", "#ffffff")).toBeCloseTo(4.54, 2);
    expect(contrastRatio("#ffffff", "#767676")).toBe(contrastRatio("#767676", "#ffffff"));
  });

  it("uses the WCAG 2.2 AA minimums", () => {
    expect(MIN_CONTRAST).toEqual({ text: 4.5, control: 3 });
  });
});

describe("CONTRAST_PAIRS (Req 29.6)", () => {
  it.each(CONTRAST_PAIRS.map((pair) => [pair.name, pair] as const))(
    "%s meets its minimum contrast",
    (_name, pair) => {
      const ratio = contrastRatio(pair.foreground, pair.background);
      expect(
        ratio,
        `${pair.name}: ${pair.foreground} on ${pair.background} is ${ratio.toFixed(2)}:1`,
      ).toBeGreaterThanOrEqual(MIN_CONTRAST[pair.kind]);
    },
  );

  it("has unique pair names", () => {
    const names = CONTRAST_PAIRS.map((pair) => pair.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it("includes every non-exempt color token in at least one pair", () => {
    const used = new Set(
      CONTRAST_PAIRS.flatMap((pair) => [pair.foreground, pair.background]).map((v) =>
        v.toLowerCase(),
      ),
    );
    const missing = colorTokenEntries()
      .filter(([path]) => !EXEMPT_COLOR_TOKENS.has(path))
      .filter(([, value]) => !used.has(value.toLowerCase()))
      .map(([path]) => path);
    expect(missing).toEqual([]);
  });

  it("checks badge text on every Status and Category badge", () => {
    for (const status of STATUSES)
      expect(hasPair("text", c.badgeFg, statusColor(status))).toBe(true);
    for (const category of CATEGORIES) {
      expect(hasPair("text", c.badgeFg, categoryColor(category))).toBe(true);
    }
  });

  it("checks badge text on every Priority badge (Req 6.7)", () => {
    for (const priority of PRIORITIES) {
      expect(hasPair("text", c.badgeFg, priorityColor(priority))).toBe(true);
    }
  });

  it("checks every Status Pin against the page surface", () => {
    for (const status of STATUSES) {
      expect(hasPair("control", statusColor(status), c.surface)).toBe(true);
    }
  });

  it("checks the focus ring and control borders on every surface", () => {
    for (const surface of [c.surface, c.surfaceMuted]) {
      expect(hasPair("control", c.focus, surface)).toBe(true);
      expect(hasPair("control", c.controlBorder, surface)).toBe(true);
    }
  });

  it("checks body and muted text on every surface", () => {
    for (const surface of [c.surface, c.surfaceMuted]) {
      expect(hasPair("text", c.text, surface)).toBe(true);
      expect(hasPair("text", c.textMuted, surface)).toBe(true);
    }
  });
});

describe("typography scale (Req 30.1)", () => {
  const sizes = Object.values(tokens.fontSize);

  it("has at most 6 sizes, all in whole CSS pixels from 12 to 30", () => {
    expect(sizes.length).toBeLessThanOrEqual(6);
    for (const size of sizes) {
      expect(size).toMatch(/^\d+px$/);
      const px = parseInt(size, 10);
      expect(px).toBeGreaterThanOrEqual(12);
      expect(px).toBeLessThanOrEqual(30);
    }
  });

  it("has no duplicate sizes", () => {
    expect(new Set(sizes).size).toBe(sizes.length);
  });
});

describe("base tokens (Req 30.1)", () => {
  it("defines a white surface, a light-gray surface and a 1px border", () => {
    expect(c.surface).toBe("#ffffff");
    const [r, g, b] = parseHex(c.surfaceMuted);
    expect(Math.min(r, g, b)).toBeGreaterThanOrEqual(0xe0);
    expect(c.surfaceMuted).not.toBe(c.surface);
    expect(tokens.border.width).toBe("1px");
  });
});

describe("badge colors (Req 30.6)", () => {
  it("gives every Status a distinct color", () => {
    const colors = STATUSES.map((status) => statusColor(status).toLowerCase());
    expect(new Set(colors).size).toBe(STATUSES.length);
  });

  it("gives every Category a distinct color", () => {
    const colors = CATEGORIES.map((category) => categoryColor(category).toLowerCase());
    expect(new Set(colors).size).toBe(CATEGORIES.length);
  });

  it("gives every Priority a distinct color (Req 6.7)", () => {
    const colors = PRIORITIES.map((priority) => priorityColor(priority).toLowerCase());
    expect(new Set(colors).size).toBe(PRIORITIES.length);
  });

  it("keeps badge text readable on every Status, Category and Priority color", () => {
    for (const color of [
      ...STATUSES.map(statusColor),
      ...CATEGORIES.map(categoryColor),
      ...PRIORITIES.map(priorityColor),
    ]) {
      expect(contrastRatio(c.badgeFg, color)).toBeGreaterThanOrEqual(MIN_CONTRAST.text);
    }
  });
});
