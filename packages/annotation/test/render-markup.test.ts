// annotation-tools task 8.11: rendering cases not covered by area-highlight.test.ts (task 8.7) and
// pin-renderer-markup.test.ts (task 8.8) (Req 7.4, 7.6, 7.7, 8.1, 8.3, 13.4, 14.2, 15.6, 18.6).
//
// - Token contrast of the Area_Highlight outline and halo and of the Arrow fill and halo against
//   the light and near-black backgrounds the design names (Req 7.7, 15.6).
// - Emphasis for a thread opened through `thread.select`. init.ts answers
//   `PanelHost.onThreadSelected` with `pins.setActive(id)`, but it does not pass the `markup`
//   input to the PinRenderer yet (task 9.5), so the path is tested from `PinRenderer.setActive`.
// - "Hide areas" across a reload and with failing Storage; every transition in the stylesheet
//   removed under reduced motion; the clip of a `position: fixed` container removed when the
//   Reference element leaves it; Area_Feedback whose Reference element does not resolve.
//
// jsdom has no layout, so element boxes, computed `position` and the viewport are supplied by the
// test. Renderers, MarkupResolver, PositionLoop, FeedbackStore and ToolController are real code.
import {
  parseAreaValue,
  tokens,
  tokensToCssVariables,
  type Anchor,
  type AreaV1,
  type FeedbackDTO,
} from "@pinpoint/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Rect } from "../src/anchor-generator";
import { createFeedbackStore, type FeedbackStore } from "../src/feedback-store";
import { createMarkupDraft } from "../src/paint/markup-draft";
import { ARROW_HALO_PX, ARROW_LINE_PX, PAINT_COLORS } from "../src/paint/paint-layer";
import { createPinRenderer, type PinRenderer, type PinRendererEnv } from "../src/pin-renderer";
import {
  areaHighlightEntries,
  createAreaHighlightRenderer,
  HIDE_AREAS_KEY,
  type AreaHighlightRenderer,
} from "../src/render/area-highlight";
import type { ClipStyle } from "../src/render/markup-resolver";
import {
  AREA_ARROWS_CLASS,
  AREA_EMPHASIS_CLASS,
  AREA_HALO_CLASS,
  AREA_HIGHLIGHT_CLASS,
  AREA_SHAPE_CLASS,
  BASE_STYLES,
  PIN_ACTIVE_CLASS,
  PIN_CLASS,
} from "../src/styles";
import { createToolController } from "../src/tools/tool-controller";
import { createUiRoot, type UiRoot } from "../src/ui-root";

// ---------------------------------------------------------------------------------------------
// Stylesheet and contrast helpers
// ---------------------------------------------------------------------------------------------

interface CssRule {
  readonly selectors: readonly string[];
  readonly declarations: ReadonlyMap<string, string>;
}

/** Innermost `selector { declarations }` rules of a stylesheet; @media wrappers are skipped. */
function cssRules(css: string): CssRule[] {
  const out: CssRule[] = [];
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const m of stripped.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const declarations = new Map<string, string>();
    for (const part of m[2]!.split(";")) {
      const i = part.indexOf(":");
      if (i > 0) declarations.set(part.slice(0, i).trim(), part.slice(i + 1).trim());
    }
    const selectors = m[1]!
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s !== "");
    out.push({ selectors, declarations });
  }
  return out;
}

/** The body of every `@media (prefers-reduced-motion: reduce)` block. */
function reducedMotionBlocks(css: string): string[] {
  const out: string[] = [];
  const marker = "@media (prefers-reduced-motion: reduce)";
  let from = 0;
  for (;;) {
    const start = css.indexOf(marker, from);
    if (start < 0) return out;
    const open = css.indexOf("{", start);
    let depth = 0;
    let end = open;
    for (; end < css.length; end++) {
      if (css[end] === "{") depth++;
      else if (css[end] === "}" && --depth === 0) break;
    }
    out.push(css.slice(open + 1, end));
    from = end + 1;
  }
}

/** The declarations of the base (single-selector) rule for `selector`. */
function ruleFor(selector: string): ReadonlyMap<string, string> {
  const found = cssRules(BASE_STYLES).filter(
    (r) => r.selectors.length === 1 && r.selectors[0] === selector,
  );
  expect(found, selector).toHaveLength(1);
  return found[0]!.declarations;
}

const CSS_VARS = tokensToCssVariables();

/** The token value behind a `var(--pp-...)` declaration value. */
function tokenOf(value: string | undefined): string {
  const m = /^var\((--pp-[a-z-]+)\)$/.exec(value ?? "");
  expect(m, `not a token variable: ${value}`).not.toBeNull();
  const resolved = CSS_VARS[m![1]!];
  expect(resolved, m![1]).toBeDefined();
  return resolved!;
}

function px(value: string | undefined): number {
  const m = /^(\d+(?:\.\d+)?)px$/.exec(value ?? "");
  expect(m, `not a px length: ${value}`).not.toBeNull();
  return Number(m![1]);
}

type Rgb = readonly [number, number, number];

function parseHex(color: string): Rgb {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  if (m === null) throw new Error(`not an opaque #rrggbb color: ${color}`);
  return [parseInt(m[1]!, 16), parseInt(m[2]!, 16), parseInt(m[3]!, 16)];
}

/** `fg` at `alpha` composited over the opaque `bg`, in 0-255 sRGB channels. */
function over(fg: string, alpha: number, bg: string): Rgb {
  const f = parseHex(fg);
  const b = parseHex(bg);
  return [0, 1, 2].map((i) => f[i]! * alpha + b[i]! * (1 - alpha)) as unknown as Rgb;
}

/** WCAG 2.x relative luminance. */
function luminance(color: string | Rgb): number {
  const rgb = typeof color === "string" ? parseHex(color) : color;
  const [r, g, b] = rgb.map((channel) => {
    const s = channel / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as unknown as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string | Rgb, b: string | Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Minimum contrast for graphical objects and their boundaries (WCAG 1.4.11; Req 7.7, 15.6). */
const MIN_GRAPHIC = 3;

/** The design's "light and dark backgrounds" (design "AreaHighlightRenderer", Testing Strategy). */
const LIGHT_BACKGROUNDS = {
  white: tokens.color.surface,
  "muted surface": tokens.color.surfaceMuted,
};
const DARK_BACKGROUNDS = { "near-black": tokens.color.inverse, black: "#000000" };

// ---------------------------------------------------------------------------------------------
// Rendering fixtures
// ---------------------------------------------------------------------------------------------

const URL_ = "https://example.test/";
const originalRaf = window.requestAnimationFrame;
const originalCaf = window.cancelAnimationFrame;

let ui: UiRoot;
let boxes: Map<Element, Rect>;
let positions: Map<Element, string>;
let viewport: { width: number; height: number };
let frames: Map<number, FrameRequestCallback>;
let nextFrame: number;
let stored: Map<string, string>;
let store: FeedbackStore<Element> | undefined;
let areas: AreaHighlightRenderer | undefined;
let pins: PinRenderer | undefined;
let opened: string[];

const storage = {
  get: (key: string) => stored.get(key) ?? null,
  set: (key: string, value: string) => void stored.set(key, value),
  remove: (key: string) => void stored.delete(key),
};

const env: PinRendererEnv & { positionOf: (node: Element) => string } = {
  rectOf: (node) => boxes.get(node) ?? { left: 0, top: 0, width: 0, height: 0 },
  styleOf: (): ClipStyle => ({ overflowX: "visible", overflowY: "visible", position: "static" }),
  positionOf: (node) => positions.get(node) ?? "static",
  viewport: () => viewport,
};

function flush(): void {
  for (let i = 0; i < 2; i++) {
    const pending = [...frames.values()];
    frames.clear();
    for (const cb of pending) cb(0);
  }
}

function div(id: string, rect: Rect | null, parent: Element = document.body): HTMLDivElement {
  const node = parent.appendChild(document.createElement("div"));
  node.id = id;
  if (rect !== null) boxes.set(node, rect);
  return node;
}

function anchor(id: string): Anchor {
  return {
    version: 1,
    tagName: "div",
    selector: `#${id}`,
    stableAttributes: { id },
    ariaLabel: null,
    textExcerpt: null,
    relativeX: 0.5,
    relativeY: 0.5,
    viewportWidth: 1280,
    viewportHeight: 800,
  };
}

/** A square in the middle of the Reference box. */
const AREA: AreaV1 = {
  version: 1,
  box: [0.25, 0.25, 0.5, 0.5],
  shape: [[0.25, 0.25, 0.75, 0.25, 0.75, 0.75, 0.25, 0.75]],
  arrows: [],
};

function feedback(id: string, createdAt: string, extra: Partial<FeedbackDTO> = {}): FeedbackDTO {
  return {
    id,
    projectId: "p",
    pageId: "page",
    canonicalUrl: URL_,
    authorId: "u",
    authorName: "U",
    title: `Title ${id}`,
    body: `Body ${id}`,
    category: "Other",
    status: "Open",
    anchor: anchor("ref"),
    createdAt,
    resolvedAt: null,
    priority: "None",
    environment: null,
    // Stored Pin number: the day of the month of `createdAt`, so creation order gives 1, 2, 3.
    pinNumber: Number(createdAt.slice(8, 10)),
    contentVersion: 1,
    editedAt: null,
    ...extra,
  } as FeedbackDTO;
}

async function load(list: FeedbackDTO[]): Promise<FeedbackStore<Element>> {
  const s = createFeedbackStore<Element>({
    api: { listPageFeedback: () => Promise.resolve({ ok: true, data: list }) },
    resolve: (a) => document.getElementById(String(a.stableAttributes.id ?? "")),
    markup: true,
  });
  store = s;
  s.setPageUrl(URL_);
  await vi.waitFor(() => expect(s.loadState.kind).toBe("loaded"));
  return s;
}

function setupRenderers(s: FeedbackStore<Element>): { a: AreaHighlightRenderer; p: PinRenderer } {
  const a = createAreaHighlightRenderer({ ui, storage, env });
  const p = createPinRenderer({
    ui,
    panel: { openThread: (id) => void opened.push(id) },
    markup: { itemsFor: (id) => s.itemsFor(id), areas: a, env },
  });
  areas = a;
  pins = p;
  return { a, p };
}

function renderAll(s: FeedbackStore<Element>): void {
  areas!.render(areaHighlightEntries(s));
  pins!.render(s.items());
  flush();
}

function areaGroups(id: string): SVGGElement[] {
  return [...areas!.element.querySelectorAll<SVGGElement>(`g[data-feedback-id="${id}"]`)];
}

function pinsOf(id: string): HTMLButtonElement[] {
  return [
    ...ui.shadow.querySelectorAll<HTMLButtonElement>(`.${PIN_CLASS}[data-feedback-id="${id}"]`),
  ];
}

beforeEach(() => {
  frames = new Map();
  nextFrame = 0;
  window.requestAnimationFrame = (cb) => {
    frames.set(++nextFrame, cb);
    return nextFrame;
  };
  window.cancelAnimationFrame = (id) => void frames.delete(id);
  ui = createUiRoot(document);
  boxes = new Map();
  positions = new Map();
  viewport = { width: 1000, height: 800 };
  stored = new Map();
  opened = [];
});

afterEach(() => {
  pins?.destroy();
  areas?.destroy();
  store?.destroy();
  pins = undefined;
  areas = undefined;
  store = undefined;
  ui.remove();
  document.body.replaceChildren();
  window.requestAnimationFrame = originalRaf;
  window.cancelAnimationFrame = originalCaf;
});

// ---------------------------------------------------------------------------------------------
// Contrast of the highlight and Arrow token pairs (Req 7.7, 15.6)
// ---------------------------------------------------------------------------------------------

describe("Area_Highlight and Arrow token contrast (Req 7.7, 15.6)", () => {
  const halo = ruleFor(`.${AREA_HALO_CLASS}`);
  const shape = ruleFor(`.${AREA_SHAPE_CLASS}`);
  const arrows = ruleFor(`.${AREA_ARROWS_CLASS}`);
  const emphasizedShape = ruleFor(
    `.${AREA_HIGHLIGHT_CLASS}.${AREA_EMPHASIS_CLASS} .${AREA_SHAPE_CLASS}`,
  );
  const emphasizedArrows = ruleFor(
    `.${AREA_HIGHLIGHT_CLASS}.${AREA_EMPHASIS_CLASS} .${AREA_ARROWS_CLASS}`,
  );

  const haloColor = tokenOf(halo.get("stroke"));
  const outlineColor = tokenOf(shape.get("stroke"));
  const fillColor = tokenOf(shape.get("fill"));
  const arrowFill = tokenOf(arrows.get("fill"));
  const arrowHalo = tokenOf(arrows.get("stroke"));
  const fillOpacities = {
    low: Number(shape.get("fill-opacity")),
    full: Number(emphasizedShape.get("fill-opacity")),
  };

  it("uses the accent and surface tokens the design names", () => {
    expect(outlineColor).toBe(tokens.color.accent);
    expect(fillColor).toBe(tokens.color.accent);
    expect(haloColor).toBe(tokens.color.surface);
    expect(arrowFill).toBe(tokens.color.accent);
    expect(arrowHalo).toBe(tokens.color.surface);
    expect(PAINT_COLORS.ink).toBe(tokens.color.accent);
    expect(PAINT_COLORS.halo).toBe(tokens.color.surface);
    expect(fillOpacities).toEqual({ low: 0.08, full: 0.18 });
  });

  it("shows the halo on both sides of the outline and outside every Arrow", () => {
    // Halo and outline share one path: the wider halo shows (halo - outline) / 2 px per side.
    expect(
      (px(halo.get("stroke-width")) - px(shape.get("stroke-width"))) / 2,
    ).toBeGreaterThanOrEqual(1);
    // Stored Arrows draw the halo stroke under the fill, so half of it shows outside.
    expect(arrows.get("paint-order")).toBe("stroke");
    expect(px(arrows.get("stroke-width")) / 2).toBeGreaterThanOrEqual(1);
    expect(px(emphasizedArrows.get("stroke-width")) / 2).toBeGreaterThanOrEqual(1);
    // Draft Arrows on the PaintLayer: a 5 px halo under a 3 px line.
    expect((ARROW_HALO_PX - ARROW_LINE_PX) / 2).toBeGreaterThanOrEqual(1);
  });

  it("keeps the outline at 3:1 or more against its halo", () => {
    expect(contrast(outlineColor, haloColor)).toBeGreaterThanOrEqual(MIN_GRAPHIC);
    expect(contrast(arrowFill, arrowHalo)).toBeGreaterThanOrEqual(MIN_GRAPHIC);
    expect(contrast(PAINT_COLORS.ink, PAINT_COLORS.halo)).toBeGreaterThanOrEqual(MIN_GRAPHIC);
  });

  it.each(Object.entries(LIGHT_BACKGROUNDS))(
    "on a %s page, the outline and Arrow keep 3:1 against the page and the filled interior",
    (_, page) => {
      // The light halo blends into a light page, so the accent outline is the visible edge.
      expect(contrast(outlineColor, page)).toBeGreaterThanOrEqual(MIN_GRAPHIC);
      expect(contrast(arrowFill, page)).toBeGreaterThanOrEqual(MIN_GRAPHIC);
      for (const alpha of Object.values(fillOpacities)) {
        expect(contrast(outlineColor, over(fillColor, alpha, page))).toBeGreaterThanOrEqual(
          MIN_GRAPHIC,
        );
      }
    },
  );

  it.each(Object.entries(DARK_BACKGROUNDS))(
    "on a %s page, the halo keeps 3:1 against the page and the filled interior",
    (_, page) => {
      // The accent alone is too dark here, so the light halo is the visible edge on both sides.
      expect(contrast(haloColor, page)).toBeGreaterThanOrEqual(MIN_GRAPHIC);
      expect(contrast(arrowHalo, page)).toBeGreaterThanOrEqual(MIN_GRAPHIC);
      for (const alpha of Object.values(fillOpacities)) {
        expect(contrast(haloColor, over(fillColor, alpha, page))).toBeGreaterThanOrEqual(
          MIN_GRAPHIC,
        );
      }
    },
  );

  it("contrast math matches WCAG reference values", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrast("#767676", "#ffffff")).toBeCloseTo(4.54, 2);
    expect(contrast(over("#000000", 0.5, "#ffffff"), "#ffffff")).toBeGreaterThan(1);
  });
});

// ---------------------------------------------------------------------------------------------
// Emphasis for a thread opened through `thread.select` (Req 7.4, 9.2, 16.9)
// ---------------------------------------------------------------------------------------------

describe("emphasis for a thread opened through thread.select", () => {
  it("emphasizes every Area and Pin of the selected Feedback without reopening the thread", async () => {
    div("ref", { left: 100, top: 100, width: 200, height: 100 });
    div("b", { left: 400, top: 100, width: 100, height: 50 });
    const group = { version: 1, items: [{ anchor: anchor("b"), area: AREA }] };
    const s = await load([
      feedback("g", "2024-01-01T00:00:00.000Z", { area: AREA, group } as Partial<FeedbackDTO>),
      feedback("other", "2024-01-02T00:00:00.000Z", { area: AREA }),
    ]);
    const { a, p } = setupRenderers(s);
    renderAll(s);
    const full = (id: string) =>
      areaGroups(id).map((g) => g.classList.contains(AREA_EMPHASIS_CLASS));
    const active = (id: string) => pinsOf(id).map((b) => b.classList.contains(PIN_ACTIVE_CLASS));
    expect(full("g")).toEqual([false, false]);

    // What init.ts does for PanelHost.onThreadSelected, which the Bridge drives with thread.select.
    p.setActive("g");
    expect(a.activeId).toBe("g");
    expect(full("g")).toEqual([true, true]);
    expect(active("g")).toEqual([true, true]);
    expect(full("other")).toEqual([false]);
    expect(active("other")).toEqual([false]);
    // The selection came from the panel, so no openThread is echoed back.
    expect(opened).toEqual([]);

    // Hovering another Pin adds emphasis there and keeps the selected thread emphasized.
    pinsOf("other")[0]!.dispatchEvent(new Event("pointerenter"));
    expect(full("other")).toEqual([true]);
    expect(full("g")).toEqual([true, true]);
    pinsOf("other")[0]!.dispatchEvent(new Event("pointerleave"));

    // A different thread moves the emphasis; clearing the selection drops it.
    p.setActive("other");
    expect(full("g")).toEqual([false, false]);
    expect(full("other")).toEqual([true]);
    p.setActive(null);
    expect(full("other")).toEqual([false]);
    expect(a.activeId).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// "Hide areas" persistence (Req 7.7)
// ---------------------------------------------------------------------------------------------

describe('"Hide areas" persistence (Req 7.7)', () => {
  function pressed(controller: ReturnType<typeof createToolController>): string | null {
    const button = [...controller.switcher.element.querySelectorAll("button")].find(
      (b) => b.textContent === "Hide areas",
    );
    expect(button).toBeDefined();
    return button!.getAttribute("aria-pressed");
  }

  it("survives a reload: the next renderer starts hidden and the switcher shows it pressed", () => {
    const first = createAreaHighlightRenderer({ ui, storage, env });
    first.setHidden(true);
    first.destroy();

    // A new page load with the same Storage.
    const second = createAreaHighlightRenderer({ ui, storage, env });
    areas = second;
    expect(second.hidden).toBe(true);
    const controller = createToolController({
      ui,
      draft: createMarkupDraft((node) => node.getBoundingClientRect()),
      areas: second,
    });
    try {
      controller.setMode({ kind: "select" });
      controller.setTool("area");
      expect(pressed(controller)).toBe("true");
      controller.setAreasHidden(false);
      expect(pressed(controller)).toBe("false");
      expect(stored.has(HIDE_AREAS_KEY)).toBe(false);
    } finally {
      controller.destroy();
    }
  });

  it("still hides and shows for this page load when Storage throws", () => {
    const failing = {
      get: (): string | null => {
        throw new Error("blocked");
      },
      set: (): void => {
        throw new Error("blocked");
      },
      remove: (): void => {
        throw new Error("blocked");
      },
    };
    const r = createAreaHighlightRenderer({ ui, storage: failing, env });
    areas = r;
    expect(r.hidden).toBe(false);
    r.setHidden(true);
    expect(r.hidden).toBe(true);
    expect(r.element.hasAttribute("hidden")).toBe(true);
    r.setHidden(false);
    expect(r.element.hasAttribute("hidden")).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
// Reduced motion (Req 13.4)
// ---------------------------------------------------------------------------------------------

describe("reduced motion (Req 13.4)", () => {
  it("removes every transition and animation in the stylesheet", () => {
    const reduced = new Map<string, Set<string>>();
    for (const block of reducedMotionBlocks(BASE_STYLES)) {
      for (const rule of cssRules(block)) {
        for (const [prop, value] of rule.declarations) {
          if (value !== "none") continue;
          for (const selector of rule.selectors) {
            const set = reduced.get(selector) ?? new Set<string>();
            set.add(prop);
            reduced.set(selector, set);
          }
        }
      }
    }
    const animated: [string, string][] = [];
    for (const rule of cssRules(BASE_STYLES)) {
      for (const prop of ["transition", "animation"]) {
        const value = rule.declarations.get(prop);
        if (value === undefined || value === "none") continue;
        for (const selector of rule.selectors) animated.push([selector, prop]);
      }
    }
    // The Area_Highlight shape and Arrows transition their emphasis.
    expect(animated.map(([s]) => s)).toEqual(
      expect.arrayContaining([`.${AREA_SHAPE_CLASS}`, `.${AREA_ARROWS_CLASS}`]),
    );
    for (const [selector, prop] of animated) {
      expect(reduced.get(selector)?.has(prop), `${selector} ${prop}`).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// clip-path for Fixed_Containers (Req 18.5, 18.6)
// ---------------------------------------------------------------------------------------------

describe("clip-path for a position: fixed container (Req 18.6)", () => {
  it("clips to the fixed container and drops the clip when the Reference leaves it", () => {
    const banner = div("banner", { left: 0, top: 700, width: 1000, height: 100 });
    const inner = div("inner", { left: 20, top: 720, width: 200, height: 60 }, banner);
    const flow = div("flow", { left: 0, top: 0, width: 400, height: 300 });
    positions.set(banner, "fixed");
    const r = createAreaHighlightRenderer({ ui, storage, env });
    areas = r;
    const item = (target: Element) => ({
      id: "f1",
      items: [{ index: 0, area: AREA, target, contentTargets: [] }],
    });

    r.render([item(inner)]);
    flush();
    const g = r.element.querySelector<SVGGElement>(`g[data-feedback-id="f1"]`)!;
    const id = /^url\(#([^)]+)\)$/.exec(g.getAttribute("clip-path") ?? "")?.[1];
    expect(id).toBeDefined();
    const rect = r.element.querySelector(`clipPath[id="${id}"] rect`)!;
    expect(["x", "y", "width", "height"].map((k) => rect.getAttribute(k))).toEqual([
      "0",
      "700",
      "1000",
      "100",
    ]);

    // The Reference element is reattached to page flow content: no clip any more.
    r.render([item(flow)]);
    flush();
    expect(g.hasAttribute("clip-path")).toBe(false);
    expect(r.element.querySelector(`clipPath[id="${id}"]`)).toBeNull();
    expect(g.hasAttribute("hidden")).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
// Unlocated Reference element (Req 8.1)
// ---------------------------------------------------------------------------------------------

describe("Area_Feedback whose Reference element does not resolve (Req 8.1)", () => {
  it("draws no highlight or Pin and keeps the Feedback and its Area in the store", async () => {
    div("ref", { left: 100, top: 100, width: 200, height: 100 });
    const s = await load([
      feedback("lost", "2024-01-01T00:00:00.000Z", { anchor: anchor("missing"), area: AREA }),
      feedback("here", "2024-01-02T00:00:00.000Z", { area: AREA }),
    ]);
    setupRenderers(s);
    renderAll(s);

    expect(areaGroups("lost")).toHaveLength(0);
    expect(pinsOf("lost")).toHaveLength(0);
    expect(areas!.placementOf("lost", 0)).toBeUndefined();
    expect(areaGroups("here")).toHaveLength(1);
    expect(pinsOf("here").map((b) => b.textContent)).toEqual(["2"]);

    // Unlocated Feedback keeps its data and Pin number, as element Feedback does.
    const lost = s.items().find((i) => i.feedback.id === "lost")!;
    expect(lost.target).toBeNull();
    expect(lost.pinNumber).toBe(1);
    expect(lost.feedback.body).toBe("Body lost");
    expect(s.located.has("lost")).toBe(false);
    expect(s.itemsFor("lost")![0]!.area).toEqual(AREA);
  });

  it("removes the highlight and Pin when the Reference element disappears later", async () => {
    const ref = div("ref", { left: 100, top: 100, width: 200, height: 100 });
    const s = await load([feedback("a", "2024-01-01T00:00:00.000Z", { area: AREA })]);
    setupRenderers(s);
    renderAll(s);
    expect(areaGroups("a")).toHaveLength(1);
    expect(pinsOf("a")).toHaveLength(1);

    ref.remove();
    s.reresolve((target) => !target.isConnected);
    renderAll(s);
    expect(areaGroups("a")).toHaveLength(0);
    expect(pinsOf("a")).toHaveLength(0);
    expect(s.items().map((i) => [i.feedback.id, i.target])).toEqual([["a", null]]);
    expect(parseAreaValue(s.itemsFor("a")![0]!.area).ok).toBe(true);
  });
});
