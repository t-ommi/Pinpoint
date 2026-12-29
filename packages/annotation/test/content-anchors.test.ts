// Broad anchor detection and Content_Anchor selection (Req 19.1, 19.2, design "Broad anchors and
// Content_Anchors").
import { parseAnchorValue, parseAreaValue, type Anchor, type Result } from "@pinpoint/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { generateAnchor, type Rect } from "../src/anchor-generator";
import { computeArea, type AreaRaster } from "../src/area/compute-area";
import {
  contentBox,
  isBroad,
  paintedCellsIn,
  selectContentAnchors,
  summedAreaTable,
  type ContentAnchorEnv,
} from "../src/area/content-anchors";
import type { MarkupBox } from "../src/area/reference";

type Box = readonly [left: number, top: number, width: number, height: number];

interface Spec {
  readonly name: string;
  readonly tag?: string;
  readonly attrs?: Readonly<Record<string, string>>;
  readonly rect: Box;
  readonly position?: string;
  readonly children?: readonly Spec[];
}

const DOC_SIZE = { width: 1000, height: 3000 };

/** Builds `specs` under `body` (0, 0, 1000, 3000) with injected boxes and positions. */
function page(specs: readonly Spec[]) {
  document.body.innerHTML = "";
  const byName = new Map<string, Element>();
  const rects = new Map<Element, Rect>([
    [document.documentElement, { left: 0, top: 0, width: 1000, height: 3000 }],
    [document.body, { left: 0, top: 0, width: 1000, height: 3000 }],
  ]);
  const positions = new Map<Element, string>();
  const build = (spec: Spec, parent: Element): void => {
    const el = document.createElement(spec.tag ?? "div");
    for (const [k, v] of Object.entries(spec.attrs ?? {})) el.setAttribute(k, v);
    const [left, top, width, height] = spec.rect;
    rects.set(el, { left, top, width, height });
    if (spec.position !== undefined) positions.set(el, spec.position);
    byName.set(spec.name, el);
    parent.append(el);
    for (const child of spec.children ?? []) build(child, el);
  };
  for (const spec of specs) build(spec, document.body);
  const el = (name: string): Element => byName.get(name)!;
  const isExcluded = (node: Element): boolean => node.closest("[data-pinpoint-root]") !== null;
  const env: ContentAnchorEnv = {
    rectOf: (node) => rects.get(node) ?? { left: 0, top: 0, width: 0, height: 0 },
    positionOf: (node) => positions.get(node) ?? "static",
    documentSizeOf: () => DOC_SIZE,
    isExcluded,
  };
  return { el, env };
}

const BODY_RECT: Rect = { left: 0, top: 0, width: 1000, height: 3000 };

/** The raster `computeArea` builds for filled rectangles on `body`. */
function paint(...boxes: Box[]): AreaRaster {
  const rects = boxes.map(([left, top, width, height]) => ({ left, top, width, height }));
  const result = computeArea({ strokes: [], arrows: [], rects }, BODY_RECT);
  if (!result.ok || result.value.raster === null) throw new Error("paint failed");
  return result.value.raster;
}

function boundsOf(...boxes: Box[]): MarkupBox {
  return {
    left: Math.min(...boxes.map((b) => b[0])),
    top: Math.min(...boxes.map((b) => b[1])),
    right: Math.max(...boxes.map((b) => b[0] + b[2])),
    bottom: Math.max(...boxes.map((b) => b[1] + b[3])),
  };
}

/** body > main > hero, features (id), contact; plus a fixed header and the UiRoot. */
const SECTIONS: readonly Spec[] = [
  {
    name: "main",
    tag: "main",
    rect: [0, 0, 1000, 1200],
    children: [
      { name: "hero", tag: "section", rect: [0, 0, 1000, 400] },
      { name: "features", tag: "section", attrs: { id: "features" }, rect: [0, 400, 1000, 400] },
      { name: "contact", tag: "section", rect: [0, 800, 1000, 400] },
    ],
  },
];

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("isBroad", () => {
  it("is true for html, body and main whatever their size", () => {
    const { el, env } = page([{ name: "main", tag: "main", rect: [0, 0, 10, 10] }]);
    expect(isBroad(document.documentElement, env)).toBe(true);
    expect(isBroad(document.body, env)).toBe(true);
    expect(isBroad(el("main"), env)).toBe(true);
  });

  it("is true for an element covering more than half the document's scrollable area", () => {
    const { el, env } = page([
      { name: "big", rect: [0, 0, 1000, 1501] },
      { name: "half", rect: [0, 0, 1000, 1500] },
    ]);
    expect(isBroad(el("big"), env)).toBe(true);
    expect(isBroad(el("half"), env)).toBe(false);
  });

  it("uses only the tag rule when the document size reads as 0", () => {
    const { el, env } = page([{ name: "big", rect: [0, 0, 1000, 3000] }]);
    expect(isBroad(el("big"), { ...env, documentSizeOf: () => ({ width: 0, height: 0 }) })).toBe(
      false,
    );
  });
});

describe("summed-area table", () => {
  it("counts the painted cells whose centers lie in a box", () => {
    const mask = new Uint8Array([1, 0, 1, 1, 1, 0, 0, 1, 1, 1, 1, 1]);
    const raster: AreaRaster = { left: 10, top: 20, cell: 2, cols: 4, rows: 3, mask };
    const table = summedAreaTable(raster);
    const brute = (i0: number, i1: number, j0: number, j1: number): number => {
      let n = 0;
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) n += mask[j * 4 + i]!;
      return n;
    };
    expect(paintedCellsIn(table, { left: 10, top: 20, width: 8, height: 6 })).toBe(
      brute(0, 3, 0, 2),
    );
    // Centers at x 13, 15 and y 23, 25: cells (1..2, 1..2).
    expect(paintedCellsIn(table, { left: 12.5, top: 22.5, width: 3, height: 3 })).toBe(
      brute(1, 2, 1, 2),
    );
    expect(paintedCellsIn(table, { left: 100, top: 100, width: 5, height: 5 })).toBe(0);
  });
});

describe("contentBox", () => {
  it("stores the element box in rounded Reference fractions", () => {
    expect(contentBox({ left: 0, top: 400, width: 1000, height: 400 }, BODY_RECT)).toEqual([
      0, 0.1333, 1, 0.1333,
    ]);
  });

  it("refuses boxes with a value outside [-1, 2] or a size that rounds to 0", () => {
    const ref: Rect = { left: 0, top: 0, width: 1000, height: 1000 };
    expect(contentBox({ left: 0, top: 500, width: 500, height: 2100 }, ref)).toBeNull();
    expect(contentBox({ left: -1100, top: 0, width: 100, height: 100 }, ref)).toBeNull();
    expect(contentBox({ left: 0, top: 0, width: 0.01, height: 100 }, ref)).toBeNull();
  });
});

describe("selectContentAnchors", () => {
  it("picks the overlapped sections, stable attribute first, with valid anchors and boxes", () => {
    const { el, env } = page(SECTIONS);
    // 100 rows over features, 150 over contact.
    const painted: Box = [100, 600, 800, 500];
    const raster = paint(painted);
    const picks = selectContentAnchors(
      { reference: document.body, bounds: boundsOf(painted), raster, arrows: [] },
      env,
    );
    expect(picks.map((p) => p.element)).toEqual([el("features"), el("contact")]);
    expect(picks[0]!.stable).toBe(true);
    expect(picks[1]!.score).toBeGreaterThan(picks[0]!.score);
    expect(picks[0]!.contentAnchor.anchor.selector).toBe("section#features");
    expect(picks[0]!.contentAnchor.box).toEqual([0, 0.1333, 1, 0.1333]);
    expect(picks[1]!.contentAnchor.box).toEqual([0, 0.2667, 1, 0.1333]);
    for (const p of picks) expect(parseAnchorValue(p.contentAnchor.anchor).ok).toBe(true);

    const computed = computeArea(
      { strokes: [], arrows: [], rects: [{ left: 100, top: 600, width: 800, height: 500 }] },
      BODY_RECT,
    );
    if (!computed.ok) throw new Error("computeArea failed");
    const area = { ...computed.value.area, contentAnchors: picks.map((p) => p.contentAnchor) };
    expect(parseAreaValue(area).ok).toBe(true);
  });

  it("drops candidates under 25% of the best score, even with a stable attribute", () => {
    const { el, env } = page(SECTIONS);
    // 5 rows over features, 200 over contact.
    const painted: Box = [100, 790, 800, 410];
    const picks = selectContentAnchors(
      { reference: document.body, bounds: boundsOf(painted), raster: paint(painted), arrows: [] },
      env,
    );
    expect(picks.map((p) => p.element)).toEqual([el("contact")]);
  });

  it("never picks an ancestor and a descendant together", () => {
    const tree = (titleAttrs?: Record<string, string>): Spec[] => [
      {
        name: "hero",
        tag: "section",
        rect: [0, 0, 1000, 400],
        children: [{ name: "title", tag: "h1", attrs: titleAttrs, rect: [100, 100, 400, 80] }],
      },
    ];
    const painted: Box = [100, 100, 400, 80];

    const plain = page(tree());
    const first = selectContentAnchors(
      { reference: document.body, bounds: boundsOf(painted), raster: paint(painted), arrows: [] },
      plain.env,
    );
    // Equal scores: document order puts the section first, and its heading is then skipped.
    expect(first.map((p) => p.element)).toEqual([plain.el("hero")]);

    const stable = page(tree({ "data-testid": "title" }));
    const second = selectContentAnchors(
      { reference: document.body, bounds: boundsOf(painted), raster: paint(painted), arrows: [] },
      stable.env,
    );
    expect(second.map((p) => p.element)).toEqual([stable.el("title")]);
  });

  it("picks at most 3, the best scores first", () => {
    const sections: Spec[] = [0, 1, 2, 3, 4].map((k) => ({
      name: `s${k}`,
      tag: "section",
      rect: [0, k * 200, 1000, 200],
    }));
    const { el, env } = page(sections);
    // s0 gets 50 rows, s1 to s3 100 rows each, s4 75 rows.
    const painted: Box = [0, 100, 1000, 850];
    const picks = selectContentAnchors(
      { reference: document.body, bounds: boundsOf(painted), raster: paint(painted), arrows: [] },
      env,
    );
    expect(picks.map((p) => p.element)).toEqual([el("s1"), el("s2"), el("s3")]);
  });

  it("skips fixed subtrees, the UiRoot, Broad descendants and elements below depth 4", () => {
    const { el, env } = page([
      {
        name: "header",
        tag: "header",
        rect: [0, 0, 1000, 300],
        position: "fixed",
        children: [{ name: "nav", tag: "nav", attrs: { id: "nav" }, rect: [0, 0, 1000, 300] }],
      },
      {
        name: "ui",
        attrs: { "data-pinpoint-root": "" },
        rect: [0, 0, 1000, 300],
        children: [{ name: "toolbar", attrs: { id: "toolbar" }, rect: [0, 0, 1000, 300] }],
      },
      {
        name: "main",
        tag: "main",
        rect: [0, 0, 1000, 300],
        children: [
          {
            name: "d2",
            rect: [0, 0, 1000, 300],
            children: [
              {
                name: "d3",
                rect: [0, 0, 1000, 300],
                children: [
                  {
                    name: "d4",
                    rect: [0, 0, 1000, 300],
                    children: [
                      { name: "deep", tag: "p", attrs: { id: "deep" }, rect: [0, 0, 1000, 300] },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ]);
    const painted: Box = [0, 0, 1000, 300];
    const picks = selectContentAnchors(
      { reference: document.body, bounds: boundsOf(painted), raster: paint(painted), arrows: [] },
      env,
    );
    // `main` is Broad and `deep` is at depth 5; of d2 to d4 only the outermost is kept.
    expect(picks.map((p) => p.element)).toEqual([el("d2")]);
  });

  it("skips elements whose box falls outside [-1, 2] in Reference fractions", () => {
    const { el, env } = page([
      {
        name: "ref",
        tag: "main",
        rect: [0, 0, 1000, 1000],
        children: [
          { name: "tall", attrs: { id: "tall" }, rect: [0, 500, 500, 2100] },
          { name: "side", rect: [500, 500, 500, 400] },
        ],
      },
    ]);
    const painted: Box = [300, 600, 400, 200];
    const raster = computeArea(
      { strokes: [], arrows: [], rects: [{ left: 300, top: 600, width: 400, height: 200 }] },
      { left: 0, top: 0, width: 1000, height: 1000 },
    );
    if (!raster.ok) throw new Error("computeArea failed");
    const picks = selectContentAnchors(
      { reference: el("ref"), bounds: boundsOf(painted), raster: raster.value.raster, arrows: [] },
      env,
    );
    expect(picks.map((p) => p.element)).toEqual([el("side")]);
    expect(picks[0]!.contentAnchor.box).toEqual([0.5, 0.5, 0.5, 0.4]);
  });

  it("scores Arrow-only Markup by the Arrow endpoints inside each candidate", () => {
    const { el, env } = page(SECTIONS);
    const arrow = { sx: 500, sy: 200, ex: 500, ey: 1000 };
    const bounds: MarkupBox = { left: 496, top: 196, right: 504, bottom: 1004 };
    const picks = selectContentAnchors(
      { reference: document.body, bounds, raster: null, arrows: [arrow] },
      env,
    );
    // The Arrow crosses features, but only its endpoints count.
    expect(picks.map((p) => p.element)).toEqual([el("hero"), el("contact")]);
  });

  it("skips a candidate whose Anchor fails and takes the next one", () => {
    const { el, env } = page(SECTIONS);
    const painted: Box = [100, 600, 800, 500];
    const anchorOf = (node: Element, x: number, y: number): Result<Anchor, unknown> =>
      node === el("features") ? { ok: false, error: "not_unique" } : generateAnchor(node, x, y);
    const picks = selectContentAnchors(
      { reference: document.body, bounds: boundsOf(painted), raster: paint(painted), arrows: [] },
      { ...env, anchorOf },
    );
    expect(picks.map((p) => p.element)).toEqual([el("contact")]);
  });
});
