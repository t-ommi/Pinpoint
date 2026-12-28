// Reference element choice, Fixed_Container lookup and the layer check
// (Req 4.1, 4.4, 18.1, 18.2, 18.3, 18.6, design "AreaBuilder" steps 2 and 4).
import { describe, expect, it } from "vitest";
import type { Rect } from "../src/anchor-generator";
import {
  checkLayers,
  chooseReference,
  fixedContainerOf,
  layerOf,
  lowestCommonAncestor,
  type MarkupBox,
} from "../src/area/reference";
import { FLOW, type LayerKey } from "../src/paint/markup-draft";

function rect(left: number, top: number, width: number, height: number): Rect {
  return { left, top, width, height };
}

function box(left: number, top: number, right: number, bottom: number): MarkupBox {
  return { left, top, right, bottom };
}

/**
 * A page with injected geometry:
 * body > main > (section > (p1, p2), header(fixed) > nav > link)
 */
function page() {
  document.body.innerHTML = "";
  const main = document.createElement("main");
  const section = document.createElement("section");
  const p1 = document.createElement("p");
  const p2 = document.createElement("p");
  const header = document.createElement("header");
  const nav = document.createElement("nav");
  const link = document.createElement("a");
  section.append(p1, p2);
  nav.append(link);
  header.append(nav);
  main.append(section, header);
  document.body.append(main);

  const rects = new Map<Element, Rect>([
    [document.documentElement, rect(0, 0, 1000, 3000)],
    [document.body, rect(0, 0, 1000, 3000)],
    [main, rect(0, 0, 1000, 2000)],
    [section, rect(100, 100, 600, 400)],
    [p1, rect(100, 100, 600, 50)],
    [p2, rect(100, 200, 600, 50)],
    [header, rect(0, 0, 1000, 60)],
    [nav, rect(10, 10, 300, 40)],
    [link, rect(20, 15, 80, 30)],
  ]);
  const positions = new Map<Element, string>([[header, "fixed"]]);
  const rectOf = (el: Element): Rect => rects.get(el) ?? rect(0, 0, 0, 0);
  const positionOf = (el: Element): string => positions.get(el) ?? "static";
  return { main, section, p1, p2, header, nav, link, rects, positions, rectOf, positionOf };
}

describe("fixedContainerOf", () => {
  it("returns the element itself when it is fixed or sticky", () => {
    const { header, positions, positionOf } = page();
    expect(fixedContainerOf(header, { positionOf })).toBe(header);
    positions.set(header, "sticky");
    expect(fixedContainerOf(header, { positionOf })).toBe(header);
  });

  it("returns the nearest fixed or sticky ancestor", () => {
    const { header, nav, link, positions, positionOf } = page();
    expect(fixedContainerOf(link, { positionOf })).toBe(header);
    positions.set(nav, "sticky");
    expect(fixedContainerOf(link, { positionOf })).toBe(nav);
  });

  it("returns null in the page flow, and layerOf maps that to FLOW", () => {
    const { p1, link, positionOf } = page();
    expect(fixedContainerOf(p1, { positionOf })).toBeNull();
    expect(layerOf(p1, { positionOf })).toBe(FLOW);
    expect(layerOf(link, { positionOf })).not.toBe(FLOW);
  });

  it("caches every element on the walk", () => {
    const { header, nav, link, p1, section, positionOf } = page();
    const cache = new WeakMap<Element, Element | null>();
    const reads: Element[] = [];
    const counting = (el: Element): string => {
      reads.push(el);
      return positionOf(el);
    };
    expect(fixedContainerOf(link, { positionOf: counting, cache })).toBe(header);
    expect(reads).toEqual([link, nav, header]);
    reads.length = 0;
    expect(fixedContainerOf(nav, { positionOf: counting, cache })).toBe(header);
    expect(reads).toEqual([]);

    expect(fixedContainerOf(p1, { positionOf: counting, cache })).toBeNull();
    reads.length = 0;
    expect(fixedContainerOf(section, { positionOf: counting, cache })).toBeNull();
    expect(reads).toEqual([]);
  });

  it("reads computed styles by default", () => {
    document.body.innerHTML = '<div id="bar" style="position: sticky"><span id="in"></span></div>';
    const bar = document.getElementById("bar")!;
    const inner = document.getElementById("in")!;
    expect(fixedContainerOf(inner)).toBe(bar);
    expect(fixedContainerOf(document.body)).toBeNull();
  });
});

describe("checkLayers", () => {
  const a = document.createElement("div");
  const b = document.createElement("div");
  const item = (...keys: LayerKey[]) => ({ layers: new Set(keys) });

  it("accepts Markup in one layer", () => {
    expect(checkLayers([item(FLOW), item(FLOW)])).toEqual({ ok: true, layer: FLOW });
    expect(checkLayers([item(a), item(a, a)])).toEqual({ ok: true, layer: a });
  });

  it("returns null as the layer when no item carries a layer key", () => {
    expect(checkLayers([])).toEqual({ ok: true, layer: null });
    expect(checkLayers([item()])).toEqual({ ok: true, layer: null });
  });

  it("returns mixed_layers for a Fixed_Container and the page flow", () => {
    const result = checkLayers([item(FLOW), item(a)]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("mixed_layers");
      expect(new Set(result.layers)).toEqual(new Set([FLOW, a]));
    }
  });

  it("returns mixed_layers for two Fixed_Containers, also within one Stroke", () => {
    expect(checkLayers([item(a), item(b)]).ok).toBe(false);
    expect(checkLayers([item(a, b)]).ok).toBe(false);
  });
});

describe("lowestCommonAncestor", () => {
  it("finds the deepest shared ancestor, counting an element as its own ancestor", () => {
    const { main, section, p1, p2, link } = page();
    expect(lowestCommonAncestor([p1, p2])).toBe(section);
    expect(lowestCommonAncestor([p1, link])).toBe(main);
    expect(lowestCommonAncestor([section, p1])).toBe(section);
    expect(lowestCommonAncestor([p1])).toBe(p1);
    expect(lowestCommonAncestor([])).toBeNull();
  });

  it("returns null for hosts in different trees", () => {
    const { p1 } = page();
    expect(lowestCommonAncestor([p1, document.createElement("div")])).toBeNull();
  });
});

describe("chooseReference", () => {
  it("returns the lowest common ancestor when its box contains the Markup", () => {
    const { section, p1, p2, rectOf } = page();
    const bounds = box(120, 110, 400, 240);
    expect(chooseReference([p1, p2], bounds, FLOW, { rectOf })).toEqual({
      element: section,
      bounds,
      contains: true,
    });
  });

  it("returns a single host whose box contains the Markup", () => {
    const { p1, rectOf } = page();
    expect(chooseReference([p1], box(150, 110, 300, 140), FLOW, { rectOf })?.element).toBe(p1);
  });

  it("walks up to the deepest ancestor that contains the Markup, within 0.5 px", () => {
    const { section, main, p1, rectOf } = page();
    // Spills 0.4 px past the section on the left: still inside the tolerance.
    expect(chooseReference([p1], box(99.6, 110, 300, 400), FLOW, { rectOf })?.element).toBe(
      section,
    );
    // Spills past the section to the right.
    expect(chooseReference([p1], box(150, 110, 800, 400), FLOW, { rectOf })?.element).toBe(main);
  });

  it("stops at body in the page flow when no element contains the Markup", () => {
    const { p1, rectOf } = page();
    const bounds = box(-50, 110, 300, 140);
    expect(chooseReference([p1], bounds, FLOW, { rectOf })).toEqual({
      element: document.body,
      bounds,
      contains: false,
    });
  });

  it("falls back to documentElement when a host is the root", () => {
    const { p1, rectOf } = page();
    const bounds = box(-50, -50, 2000, 4000);
    expect(
      chooseReference([document.documentElement, p1], bounds, FLOW, { rectOf })?.element,
    ).toBe(document.documentElement);
  });

  it("chooses inside the Fixed_Container when the container contains the Markup", () => {
    const { header, nav, link, rectOf } = page();
    expect(chooseReference([link], box(25, 18, 90, 40), header, { rectOf })?.element).toBe(link);
    expect(chooseReference([link], box(15, 12, 200, 45), header, { rectOf })?.element).toBe(nav);
    expect(chooseReference([link], box(5, 5, 900, 55), header, { rectOf })?.element).toBe(header);
  });

  it("stops at the Fixed_Container and clips the Markup to its box (Req 18.6)", () => {
    const { header, link, rectOf } = page();
    // The brush spills below the 60 px header over page flow content that the main box contains.
    expect(chooseReference([link], box(10, 20, 500, 90), header, { rectOf })).toEqual({
      element: header,
      bounds: box(10, 20, 500, 60),
      contains: false,
    });
  });

  it("stays in the Fixed_Container layer when the hosts lie outside it", () => {
    const { header, p1, rectOf } = page();
    const result = chooseReference([p1], box(120, 110, 300, 140), header, { rectOf });
    expect(result?.element).toBe(header);
    expect(result?.contains).toBe(false);
    // Disjoint from the 60 px header: a zero-height box on its bottom edge.
    expect(result?.bounds).toEqual(box(120, 60, 300, 60));
  });

  it("never chooses an excluded element", () => {
    const { main, section, p1, rectOf } = page();
    const isExcluded = (el: Element): boolean => el === section;
    expect(
      chooseReference([p1], box(120, 110, 600, 400), FLOW, { rectOf, isExcluded })?.element,
    ).toBe(main);
    // An excluded host is ignored, so it does not widen the common ancestor.
    const ui = document.createElement("pinpoint-root");
    document.documentElement.append(ui);
    const skipUi = (el: Element): boolean => el === ui;
    expect(
      chooseReference([p1, ui], box(120, 110, 300, 140), FLOW, { rectOf, isExcluded: skipUi })
        ?.element,
    ).toBe(p1);
    ui.remove();
  });

  it("uses the injected parent lookup on a detached synthetic tree", () => {
    const root = document.createElement("div");
    const left = document.createElement("div");
    const right = document.createElement("div");
    const parents = new Map<Element, Element>([
      [left, root],
      [right, root],
    ]);
    const rects = new Map<Element, Rect>([
      [root, rect(0, 0, 100, 100)],
      [left, rect(0, 0, 50, 100)],
      [right, rect(50, 0, 50, 100)],
    ]);
    const env = {
      rectOf: (el: Element) => rects.get(el)!,
      parentOf: (el: Element) => parents.get(el) ?? null,
    };
    expect(chooseReference([left, right], box(10, 10, 90, 90), FLOW, env)?.element).toBe(root);
    // Nothing contains it: the walk ends at the top of the tree.
    expect(chooseReference([left], box(-10, 10, 90, 90), FLOW, env)).toEqual({
      element: root,
      bounds: box(-10, 10, 90, 90),
      contains: false,
    });
  });

  it("returns null without usable hosts", () => {
    const { rectOf } = page();
    expect(chooseReference([], box(0, 0, 1, 1), FLOW, { rectOf })).toBeNull();
  });
});
