// annotation-tools task 8.7: the AreaHighlightRenderer (Req 7.1, 7.3, 7.4, 7.6, 7.7, 7.8, 8.3,
// 13.4, 18.5, 18.6).
//
// jsdom has no layout, so element boxes, computed `position` and the viewport are supplied by the
// test. The renderer, MarkupResolver, PositionLoop, FeedbackStore and ToolController are the real
// code. Animation frames are queued and run by the test.
import { parseAreaValue, type Anchor, type AreaV1, type FeedbackDTO } from "@pinpoint/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Rect } from "../src/anchor-generator";
import { createFeedbackStore } from "../src/feedback-store";
import { createMarkupDraft } from "../src/paint/markup-draft";
import {
  areaHighlightEntries,
  arrowPolygon,
  createAreaHighlightRenderer,
  HIDE_AREAS_KEY,
  type AreaHighlightEntry,
  type AreaHighlightRenderer,
  type AreaHighlightRendererOptions,
} from "../src/render/area-highlight";
import type { ClipStyle } from "../src/render/markup-resolver";
import {
  AREA_ARROWS_CLASS,
  AREA_EMPHASIS_CLASS,
  AREA_HIGHLIGHT_CLASS,
  AREA_LAYER_CLASS,
  AREA_SHAPE_CLASS,
  BASE_STYLES,
} from "../src/styles";
import { createToolController, type AreasPort } from "../src/tools/tool-controller";
import { createUiRoot, type UiRoot } from "../src/ui-root";

const originalRaf = window.requestAnimationFrame;
const originalCaf = window.cancelAnimationFrame;

let ui: UiRoot;
let renderer: AreaHighlightRenderer;
let boxes: Map<Element, Rect>;
let positions: Map<Element, string>;
let styleReads: number;
let viewport: { width: number; height: number };
let frames: Map<number, FrameRequestCallback>;
let nextFrame: number;
let stored: Map<string, string>;

const storage = {
  get: (key: string) => stored.get(key) ?? null,
  set: (key: string, value: string) => void stored.set(key, value),
  remove: (key: string) => void stored.delete(key),
};

function flush(): number {
  const pending = [...frames.values()];
  frames.clear();
  for (const cb of pending) cb(0);
  return pending.length;
}

function setup(extra: Partial<AreaHighlightRendererOptions> = {}): void {
  renderer = createAreaHighlightRenderer({
    ui,
    storage,
    env: {
      rectOf: (node) => boxes.get(node) ?? { left: 0, top: 0, width: 0, height: 0 },
      positionOf: (node) => positions.get(node) ?? "static",
      styleOf: (): ClipStyle => {
        styleReads++;
        return { overflowX: "visible", overflowY: "visible", position: "static" };
      },
      viewport: () => viewport,
    },
    ...extra,
  });
}

function div(id: string, parent: Element = document.body): HTMLDivElement {
  const node = document.createElement("div");
  node.id = id;
  parent.appendChild(node);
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

/** A square of half the Reference box and one Arrow along its diagonal. */
const AREA: AreaV1 = {
  version: 1,
  box: [0, 0, 0.5, 0.5],
  shape: [[0, 0, 0.5, 0, 0.5, 0.5, 0, 0.5]],
  arrows: [[0, 0, 0.5, 0.5]],
};

const ARROW_ONLY: AreaV1 = { version: 1, box: [0, 0, 1, 1], shape: [], arrows: [[0, 0, 1, 1]] };

function groupsOf(id: string): SVGGElement[] {
  return [...renderer.element.querySelectorAll<SVGGElement>(`g[data-feedback-id="${id}"]`)];
}

function only(id: string): SVGGElement {
  const found = groupsOf(id);
  expect(found).toHaveLength(1);
  return found[0]!;
}

function shapeD(g: Element): string {
  return g.querySelector(`.${AREA_SHAPE_CLASS}`)!.getAttribute("d") ?? "";
}

function entry(
  id: string,
  target: Element | null,
  area: AreaV1 | null = AREA,
  contentTargets: (Element | null)[] = [],
): AreaHighlightEntry {
  return { id, items: [{ index: 0, area, target, contentTargets }] };
}

let ref: HTMLDivElement;

beforeEach(() => {
  frames = new Map();
  nextFrame = 0;
  window.requestAnimationFrame = (cb) => {
    frames.set(++nextFrame, cb);
    return nextFrame;
  };
  window.cancelAnimationFrame = (id) => void frames.delete(id);
  ui = createUiRoot(document);
  ref = div("ref");
  boxes = new Map([[ref, { left: 100, top: 50, width: 200, height: 100 }]]);
  positions = new Map();
  styleReads = 0;
  viewport = { width: 1000, height: 800 };
  stored = new Map();
  setup();
});

afterEach(() => {
  renderer.destroy();
  ui.remove();
  document.body.replaceChildren();
  window.requestAnimationFrame = originalRaf;
  window.cancelAnimationFrame = originalCaf;
});

describe("AreaHighlightRenderer layer", () => {
  it("fixtures are valid Areas", () => {
    expect(parseAreaValue(AREA).ok).toBe(true);
    expect(parseAreaValue(ARROW_ONLY).ok).toBe(true);
  });

  it("is one aria-hidden SVG inside the UiRoot, under the overlay and Pinpoint UI", () => {
    expect(renderer.element.namespaceURI).toBe("http://www.w3.org/2000/svg");
    expect(renderer.element.getRootNode()).toBe(ui.shadow);
    expect(renderer.element.nextElementSibling).toBe(ui.overlay);
    expect(renderer.element.getAttribute("aria-hidden")).toBe("true");
    expect(renderer.element.getAttribute("class")).toBe(AREA_LAYER_CLASS);
  });

  it("never takes pointer events (Req 7.6)", () => {
    expect(BASE_STYLES).toMatch(
      new RegExp(`\\.${AREA_LAYER_CLASS} \\{[^}]*position: fixed;[^}]*pointer-events: none;`),
    );
    expect(BASE_STYLES).toContain(`.${AREA_LAYER_CLASS} * { pointer-events: none; }`);
  });

  it("removes transitions under prefers-reduced-motion (Req 13.4)", () => {
    expect(BASE_STYLES).toMatch(/\.pp-area-shape \{[^}]*transition: fill-opacity 120ms/);
    expect(BASE_STYLES).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{\s*\.pp-area-shape, \.pp-area-arrows \{ transition: none; \}/,
    );
  });
});

describe("AreaHighlightRenderer drawing", () => {
  it("draws an even-odd path and Arrow polygons at the Reference box in the next frame", () => {
    renderer.render([entry("f1", ref)]);
    const g = only("f1");
    expect(g.hasAttribute("hidden")).toBe(true);
    expect(flush()).toBe(1);
    expect(g.hasAttribute("hidden")).toBe(false);
    expect(g.getAttribute("class")).toBe(AREA_HIGHLIGHT_CLASS);
    const shape = g.querySelector(`.${AREA_SHAPE_CLASS}`)!;
    expect(shape.getAttribute("fill-rule")).toBe("evenodd");
    expect(shape.getAttribute("d")).toBe("M100 50 L200 50 L200 100 L100 100 Z");
    const arrows = g.querySelector(`.${AREA_ARROWS_CLASS}`)!.getAttribute("d")!;
    expect(arrows.startsWith("M")).toBe(true);
    // The tip sits on the Arrow end point (200, 100).
    expect(arrows).toContain("L200 100");
  });

  it("skips element items and unlocated items (Req 8.1)", () => {
    const other = div("other");
    renderer.render([entry("element", other, null), entry("unlocated", null)]);
    flush();
    expect(renderer.element.querySelectorAll("g")).toHaveLength(0);
    expect(renderer.placementOf("element", 0)).toBeUndefined();
  });

  it("draws an Arrow-only Area with an empty shape", () => {
    renderer.render([entry("f1", ref, ARROW_ONLY)]);
    flush();
    const g = only("f1");
    expect(shapeD(g)).toBe("");
    expect(g.querySelector(`.${AREA_ARROWS_CLASS}`)!.getAttribute("d")).not.toBe("");
  });

  it("follows the Reference element and recomputes only when a box changed (Req 7.3)", () => {
    renderer.render([entry("f1", ref)]);
    flush();
    const reads = styleReads;
    expect(reads).toBeGreaterThan(0);

    renderer.refresh();
    flush();
    expect(styleReads).toBe(reads);

    boxes.set(ref, { left: 0, top: 0, width: 400, height: 200 });
    renderer.refresh();
    flush();
    expect(styleReads).toBeGreaterThan(reads);
    expect(shapeD(only("f1"))).toBe("M0 0 L200 0 L200 100 L0 100 Z");
  });

  it("schedules a frame on page scroll", () => {
    renderer.render([entry("f1", ref)]);
    flush();
    boxes.set(ref, { left: 100, top: -50, width: 200, height: 100 });
    window.dispatchEvent(new Event("scroll"));
    expect(flush()).toBe(1);
    expect(shapeD(only("f1"))).toBe("M100 -50 L200 -50 L200 0 L100 0 Z");
  });

  it("places through the first resolved Content_Anchor", () => {
    const content = div("content");
    boxes.set(content, { left: 500, top: 500, width: 100, height: 50 });
    const area: AreaV1 = {
      ...AREA,
      contentAnchors: [{ anchor: anchor("content"), box: AREA.box }],
    };
    expect(parseAreaValue(area).ok).toBe(true);
    // The Content_Anchor box equals the Area box, so the Area fills the live content box.
    boxes.set(ref, { left: 0, top: 0, width: 1000, height: 1000 });
    renderer.render([entry("f1", ref, area, [content])]);
    flush();
    expect(shapeD(only("f1"))).toBe("M500 500 L600 500 L600 550 L500 550 Z");
    expect(renderer.placementOf("f1", 0)?.moved).toBe(false);
  });

  it("omits the highlight when the Area lies outside the element's visible box (Req 8.3)", () => {
    renderer.render([entry("f1", ref)]);
    flush();
    expect(only("f1").hasAttribute("hidden")).toBe(false);
    // A zero-size Reference box has no visible content.
    boxes.set(ref, { left: 100, top: 50, width: 0, height: 0 });
    renderer.refresh();
    flush();
    expect(only("f1").hasAttribute("hidden")).toBe(true);
    expect(renderer.placementOf("f1", 0)).toBeNull();
  });

  it("hides Areas more than one viewport away but keeps their placement for the Pin", () => {
    boxes.set(ref, { left: 100, top: 5000, width: 200, height: 100 });
    renderer.render([entry("f1", ref)]);
    flush();
    expect(only("f1").hasAttribute("hidden")).toBe(true);
    expect(renderer.placementOf("f1", 0)?.box.top).toBe(5000);
  });

  it("hides the Area of a detached Reference element", () => {
    renderer.render([entry("f1", ref)]);
    flush();
    ref.remove();
    renderer.refresh();
    flush();
    expect(only("f1").hasAttribute("hidden")).toBe(true);
    expect(renderer.placementOf("f1", 0)).toBeNull();
  });

  it("removes groups for items no longer rendered", () => {
    renderer.render([entry("f1", ref), entry("f2", ref)]);
    flush();
    expect(renderer.element.querySelectorAll("g")).toHaveLength(2);
    renderer.render([entry("f2", ref)]);
    expect(renderer.element.querySelectorAll('g[data-feedback-id="f1"]')).toHaveLength(0);
    expect(renderer.element.querySelectorAll("g")).toHaveLength(1);
  });

  it("reports a fresh placement to Pins before the next frame", () => {
    renderer.render([entry("f1", ref)]);
    flush();
    boxes.set(ref, { left: 10, top: 20, width: 200, height: 100 });
    const p = renderer.placementOf("f1", 0)!;
    expect(p.box).toEqual({ left: 10, top: 20, width: 100, height: 50 });
  });
});

describe("AreaHighlightRenderer Fixed_Containers (Req 18.5, 18.6)", () => {
  it("clips an Area inside a sticky header to the header's live box", () => {
    const header = div("header");
    const inner = div("inner", header);
    positions.set(header, "sticky");
    boxes.set(header, { left: 0, top: 0, width: 1000, height: 60 });
    boxes.set(inner, { left: 10, top: 10, width: 100, height: 40 });
    renderer.render([entry("f1", inner), entry("flow", ref)]);
    flush();

    const g = only("f1");
    const clip = g.getAttribute("clip-path");
    expect(clip).toMatch(/^url\(#pp-area-clip-\d+\)$/);
    const id = /#([^)]+)/.exec(clip!)![1]!;
    const rect = renderer.element.querySelector(`clipPath[id="${id}"] rect`)!;
    expect(rect.parentElement!.getAttribute("clipPathUnits")).toBe("userSpaceOnUse");
    expect([rect.getAttribute("x"), rect.getAttribute("y")]).toEqual(["0", "0"]);
    expect([rect.getAttribute("width"), rect.getAttribute("height")]).toEqual(["1000", "60"]);
    expect(only("flow").hasAttribute("clip-path")).toBe(false);

    // The header sticks: its box moves, and the clip follows in the next frame.
    boxes.set(header, { left: 0, top: 30, width: 1000, height: 60 });
    window.dispatchEvent(new Event("scroll"));
    flush();
    expect(rect.getAttribute("y")).toBe("30");
  });
});

describe("AreaHighlightRenderer emphasis (Req 7.4, 16.9)", () => {
  it("draws every item of the hovered or active Feedback at full emphasis, others low", () => {
    const second = div("second");
    boxes.set(second, { left: 400, top: 50, width: 200, height: 100 });
    const group: AreaHighlightEntry = {
      id: "g",
      items: [
        { index: 0, area: AREA, target: ref, contentTargets: [] },
        { index: 1, area: AREA, target: second, contentTargets: [] },
      ],
    };
    renderer.render([group, entry("other", ref)]);
    flush();
    const full = (g: Element) => g.classList.contains(AREA_EMPHASIS_CLASS);
    const items = groupsOf("g");
    expect(items).toHaveLength(2);
    expect([...items, only("other")].map(full)).toEqual([false, false, false]);

    renderer.setHovered("g");
    expect([...items, only("other")].map(full)).toEqual([true, true, false]);
    renderer.setActive("other");
    expect([...items, only("other")].map(full)).toEqual([true, true, true]);
    renderer.setHovered(null);
    expect([...items, only("other")].map(full)).toEqual([false, false, true]);
    expect(renderer.activeId).toBe("other");
  });

  it("uses a dashed outline at low emphasis and a solid one at full, not color alone (Req 7.7)", () => {
    expect(BASE_STYLES).toMatch(
      /\.pp-area-shape \{[^}]*fill-opacity: 0\.08;[^}]*stroke-dasharray: 6 4;/,
    );
    expect(BASE_STYLES).toMatch(
      /\.pp-area\.pp-area-emphasis \.pp-area-shape \{\s*fill-opacity: 0\.18;\s*stroke-dasharray: none;/,
    );
    expect(BASE_STYLES).toMatch(/\.pp-area-halo \{[^}]*stroke: var\(--pp-color-surface\);/);
  });

  it("applies the current emphasis to Areas added later", () => {
    renderer.setActive("f1");
    renderer.render([entry("f1", ref)]);
    expect(only("f1").classList.contains(AREA_EMPHASIS_CLASS)).toBe(true);
  });
});

describe('AreaHighlightRenderer "Hide areas" (Req 7.7)', () => {
  it("hides the layer and persists the setting in Storage", () => {
    renderer.render([entry("f1", ref)]);
    flush();
    expect(renderer.hidden).toBe(false);
    renderer.setHidden(true);
    expect(renderer.hidden).toBe(true);
    expect(renderer.element.hasAttribute("hidden")).toBe(true);
    expect(stored.get(HIDE_AREAS_KEY)).toBe("1");

    // No work while hidden: scroll schedules nothing.
    window.dispatchEvent(new Event("scroll"));
    expect(flush()).toBe(0);

    boxes.set(ref, { left: 0, top: 0, width: 200, height: 100 });
    renderer.setHidden(false);
    expect(stored.has(HIDE_AREAS_KEY)).toBe(false);
    expect(renderer.element.hasAttribute("hidden")).toBe(false);
    flush();
    expect(shapeD(only("f1"))).toBe("M0 0 L100 0 L100 50 L0 50 Z");
  });

  it("starts hidden when Storage says so", () => {
    renderer.destroy();
    stored.set(HIDE_AREAS_KEY, "1");
    setup();
    expect(renderer.hidden).toBe(true);
    expect(renderer.element.hasAttribute("hidden")).toBe(true);
  });

  it("is the ToolController's AreasPort", () => {
    const port: AreasPort = renderer;
    const controller = createToolController({
      ui,
      draft: createMarkupDraft((node) => node.getBoundingClientRect()),
      areas: port,
    });
    controller.setAreasHidden(true);
    expect(stored.get(HIDE_AREAS_KEY)).toBe("1");
    controller.setAreasHidden(false);
    expect(stored.has(HIDE_AREAS_KEY)).toBe(false);
    controller.destroy();
  });
});

describe("AreaHighlightRenderer with the FeedbackStore", () => {
  function dto(id: string, extra: Partial<FeedbackDTO>): FeedbackDTO {
    return {
      id,
      projectId: "p",
      pageId: "page",
      canonicalUrl: "https://example.test/",
      authorId: "u",
      authorName: "U",
      title: id,
      body: "Body",
      category: "Bug",
      status: "Open",
      anchor: anchor("ref"),
      createdAt: "2026-01-01T00:00:00.000Z",
      resolvedAt: null,
      priority: "None",
      environment: null,
      pinNumber: 1,
      contentVersion: 1,
      editedAt: null,
      area: null,
      group: null,
      markupVersion: 1,
      markupEditedAt: null,
      canEditMarkup: true,
      ...extra,
    };
  }

  it("draws each located Group_Item with an Area and skips the unlocated one (Req 16.10)", async () => {
    div("second");
    const list = [
      dto("a", { area: AREA }),
      dto("g", {
        area: AREA,
        group: {
          version: 1,
          items: [
            { anchor: anchor("second"), area: AREA },
            { anchor: anchor("missing"), area: AREA },
          ],
        },
      }),
      dto("plain", {}),
    ];
    const store = createFeedbackStore<Element>({
      api: { listPageFeedback: () => Promise.resolve({ ok: true, data: list }) },
      resolve: (a) => document.getElementById(a.stableAttributes.id ?? ""),
      markup: true,
    });
    store.setPageUrl("https://example.test/");
    await new Promise((r) => setTimeout(r, 0));

    renderer.render(areaHighlightEntries(store));
    const keys = [...renderer.element.querySelectorAll("g")].map(
      (g) => `${g.getAttribute("data-feedback-id")}:${g.getAttribute("data-item")}`,
    );
    expect(keys).toEqual(["a:0", "g:0", "g:1"]);
    store.destroy();
  });
});

describe("arrowPolygon", () => {
  it("joins a 3 px shaft to a 14 px head ending at the tip", () => {
    const p = arrowPolygon(0, 0, 100, 0)!;
    expect(p).toHaveLength(7);
    expect(p[0]).toEqual({ x: 0, y: 1.5 });
    expect(p[1]).toEqual({ x: 86, y: 1.5 });
    expect(p[2]).toEqual({ x: 86, y: 7 });
    expect(p[3]).toEqual({ x: 100, y: 0 });
    expect(p[4]).toEqual({ x: 86, y: -7 });
    expect(p[5]).toEqual({ x: 86, y: -1.5 });
    expect(p[6]).toEqual({ x: 0, y: -1.5 });
  });

  it("is null for a zero-length Arrow", () => {
    expect(arrowPolygon(5, 5, 5, 5)).toBeNull();
  });
});

describe("AreaHighlightRenderer destroy", () => {
  it("removes the layer and stops scheduling frames", () => {
    renderer.render([entry("f1", ref)]);
    flush();
    renderer.destroy();
    expect(renderer.element.isConnected).toBe(false);
    window.dispatchEvent(new Event("scroll"));
    expect(flush()).toBe(0);
    renderer.destroy();
  });
});
