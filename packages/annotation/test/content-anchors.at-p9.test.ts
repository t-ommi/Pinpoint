// Feature: annotation-tools, Property 9: Content_Anchor selection
// **Validates: Requirements 19.1, 19.2**
//
// For any broad Reference element with random descendant boxes and a random painted mask, the
// selected Content_Anchors number at most 3, none is an ancestor of another, each passes
// `parseAnchorValue`, each stored box is within [-1, 2], and the order matches the
// stable-attribute-then-score rule.
//
// Beyond those invariants, the picks are compared exactly with an independent model of the
// design's selection rule ("Broad anchors and Content_Anchors"):
// - Candidates: descendants up to depth 4 (children are depth 1), outside excluded and `fixed` or
//   `sticky` subtrees, with a non-empty box that overlaps the Markup box `B`, is not Broad, and
//   whose box in rounded Reference fractions lies within [-1, 2] with a size above 0.
// - Score: painted cells whose center lies in the box (brute force over the mask), plus one per
//   Arrow endpoint in the box. Scores of 0 or under 25% of the best are dropped.
// - Order: stable attribute first, then score, then document order. Taken greedily, skipping
//   ancestors and descendants of earlier picks and failed Anchors, up to 3.
import { parseAnchorValue, parseAreaValue, type Anchor, type Result } from "@pinpoint/shared";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { generateAnchor, type Rect } from "../src/anchor-generator";
import type { AreaArrowInput, AreaRaster } from "../src/area/compute-area";
import { isBroad, selectContentAnchors, type ContentAnchorEnv } from "../src/area/content-anchors";
import type { MarkupBox } from "../src/area/reference";

const RUNS = { numRuns: 300 };
const DOC_SIZE = { width: 1000, height: 2000 };
const DOC_AREA = DOC_SIZE.width * DOC_SIZE.height;

/** Integers without fast-check's bias toward small values, so boxes and paint spread out. */
const int = (range: { min: number; max: number }): fc.Arbitrary<number> =>
  fc.noBias(fc.integer(range));

type StableKind = "none" | "testid" | "reviewid" | "id" | "generatedId";
type AnchorMode = "ok" | "fail" | "invalid";

interface NodeSpec {
  /** Parent index; -1 is the Reference element. */
  readonly parent: number;
  readonly tag: string;
  /** Box relative to the parent box, in hundredths of the parent's size. */
  readonly fx: number;
  readonly fy: number;
  readonly fw: number;
  readonly fh: number;
  /** Multiplies the size, so some boxes leave the [-1, 2] range or become Broad. */
  readonly scale: 1 | 3;
  readonly position: string;
  readonly excludedRoot: boolean;
  readonly stable: StableKind;
  readonly anchorMode: AnchorMode;
}

interface CellRect {
  readonly i: number;
  readonly j: number;
  readonly w: number;
  readonly h: number;
}

interface Scenario {
  readonly refKind: "body" | "main" | "bigDiv";
  readonly ref: Rect;
  readonly nodes: readonly NodeSpec[];
  readonly raster: {
    readonly ox: number;
    readonly oy: number;
    readonly cell: number;
    readonly cols: number;
    readonly rows: number;
    readonly paint: readonly CellRect[];
  } | null;
  readonly arrows: readonly AreaArrowInput[];
  readonly pad: readonly [number, number, number, number];
  readonly fallbackBounds: MarkupBox;
}

/** Mostly well inside the parent; sometimes the full size, empty, or overflowing. */
const sizeArb = fc.oneof(
  { weight: 14, arbitrary: int({ min: 10, max: 80 }) },
  { weight: 2, arbitrary: fc.constant(100) },
  { weight: 1, arbitrary: fc.constant(0) },
  { weight: 2, arbitrary: int({ min: 81, max: 130 }) },
);

/** Mostly inside the parent; sometimes before it or past its far edge. */
const offsetArb = fc.oneof(
  { weight: 4, arbitrary: int({ min: 0, max: 60 }) },
  { weight: 1, arbitrary: int({ min: -30, max: 100 }) },
);

const nodeArb = (i: number): fc.Arbitrary<NodeSpec> =>
  fc.record({
    parent:
      i === 0
        ? fc.constant(-1)
        : fc.oneof(
            { weight: 3, arbitrary: int({ min: -1, max: i - 1 }) },
            { weight: 1, arbitrary: fc.constant(i - 1) },
            { weight: 2, arbitrary: fc.constant(-1) },
          ),
    tag: fc.oneof(
      { weight: 6, arbitrary: fc.constantFrom("div", "section", "article", "p", "span") },
      { weight: 1, arbitrary: fc.constant("main") },
    ),
    fx: offsetArb,
    fy: offsetArb,
    fw: sizeArb,
    fh: sizeArb,
    scale: fc.oneof(
      { weight: 6, arbitrary: fc.constant(1 as const) },
      { weight: 1, arbitrary: fc.constant(3 as const) },
    ),
    position: fc.oneof(
      { weight: 8, arbitrary: fc.constant("static") },
      { weight: 2, arbitrary: fc.constantFrom("relative", "absolute") },
      { weight: 1, arbitrary: fc.constantFrom("fixed", "sticky") },
    ),
    excludedRoot: int({ min: 0, max: 12 }).map((v) => v === 0),
    stable: fc.oneof(
      { weight: 4, arbitrary: fc.constant("none" as const) },
      {
        weight: 3,
        arbitrary: fc.constantFrom(
          "testid" as const,
          "reviewid" as const,
          "id" as const,
          "generatedId" as const,
        ),
      },
    ),
    anchorMode: fc.oneof(
      { weight: 10, arbitrary: fc.constant("ok" as const) },
      { weight: 1, arbitrary: fc.constantFrom("fail" as const, "invalid" as const) },
    ),
  });

const scenarioArb: fc.Arbitrary<Scenario> = fc.noBias(fc.integer({ min: 2, max: 16 })).chain((n) =>
  fc.record({
    refKind: fc.constantFrom("body" as const, "main" as const, "bigDiv" as const),
    // At least 800 x 1300 px, so every variant also covers more than half the document.
    ref: fc.record({
      left: int({ min: -20, max: 20 }),
      top: int({ min: -50, max: 50 }),
      width: int({ min: 800, max: 1000 }),
      height: int({ min: 1300, max: 2000 }),
    }),
    nodes: fc.tuple(...Array.from({ length: n }, (_, i) => nodeArb(i))),
    raster: fc.option(
      fc
        .record({
          ox: int({ min: -40, max: 40 }),
          oy: int({ min: -40, max: 40 }),
          cell: fc.constantFrom(2, 3, 4, 5, 8),
          // Share of the Reference box the grid spans, in hundredths per axis.
          spanX: int({ min: 1, max: 105 }),
          spanY: int({ min: 1, max: 105 }),
        })
        .map(({ ox, oy, cell, spanX, spanY }) => ({
          ox,
          oy,
          cell,
          cols: Math.max(1, Math.ceil((spanX * 10) / cell)),
          rows: Math.max(1, Math.ceil((spanY * 20) / cell)),
        }))
        .chain((g) =>
          fc.record({
            ox: fc.constant(g.ox),
            oy: fc.constant(g.oy),
            cell: fc.constant(g.cell),
            cols: fc.constant(g.cols),
            rows: fc.constant(g.rows),
            paint: fc.array(
              fc.record({
                i: int({ min: 0, max: g.cols - 1 }),
                j: int({ min: 0, max: g.rows - 1 }),
                w: int({ min: 1, max: g.cols }),
                h: int({ min: 1, max: g.rows }),
              }),
              { minLength: 1, maxLength: 4 },
            ),
          }),
        ),
      { freq: 4 },
    ),
    arrows: fc.array(
      fc.record({
        sx: int({ min: -20, max: 1020 }),
        sy: int({ min: -50, max: 2050 }),
        ex: int({ min: -20, max: 1020 }),
        ey: int({ min: -50, max: 2050 }),
      }),
      { maxLength: 3 },
    ),
    pad: fc.tuple(
      int({ min: -30, max: 30 }),
      int({ min: -30, max: 30 }),
      int({ min: -30, max: 30 }),
      int({ min: -30, max: 30 }),
    ),
    fallbackBounds: fc
      .record({
        left: int({ min: 0, max: 900 }),
        top: int({ min: 0, max: 1800 }),
        w: int({ min: 0, max: 400 }),
        h: int({ min: 0, max: 400 }),
      })
      .map((b) => ({ left: b.left, top: b.top, right: b.left + b.w, bottom: b.top + b.h })),
  }),
);

// ---------------------------------------------------------------------------------------------
// Building the synthetic page

interface Built {
  readonly reference: Element;
  readonly elements: readonly Element[];
  readonly rects: readonly Rect[];
  readonly depths: readonly number[];
  /** Node indexes in document order (preorder). */
  readonly preorder: readonly number[];
  readonly raster: AreaRaster | null;
  /** Painted cell centers. */
  readonly centers: readonly (readonly [number, number])[];
  readonly bounds: MarkupBox;
  readonly env: ContentAnchorEnv;
  readonly isExcluded: (el: Element) => boolean;
  readonly calls: { el: Element; x: number; y: number }[];
}

function build(s: Scenario): Built {
  document.body.innerHTML = "";
  let reference: Element;
  if (s.refKind === "body") {
    reference = document.body;
  } else {
    reference = document.createElement(s.refKind === "main" ? "main" : "div");
    document.body.append(reference);
  }
  const rectMap = new Map<Element, Rect>([[reference, s.ref]]);
  const positions = new Map<Element, string>();

  const elements: Element[] = [];
  const rects: Rect[] = [];
  const depths: number[] = [];
  s.nodes.forEach((spec, i) => {
    const el = document.createElement(spec.tag);
    if (spec.excludedRoot) el.setAttribute("data-pinpoint-root", "");
    if (spec.stable === "testid") el.setAttribute("data-testid", `t${i}`);
    if (spec.stable === "reviewid") el.setAttribute("data-review-id", `r${i}`);
    if (spec.stable === "id") el.setAttribute("id", `n${i}`);
    if (spec.stable === "generatedId") el.setAttribute("id", `g${10000 + i}`);
    const parentEl = spec.parent === -1 ? reference : elements[spec.parent]!;
    const p = spec.parent === -1 ? s.ref : rects[spec.parent]!;
    parentEl.append(el);
    const rect: Rect = {
      left: p.left + Math.round((spec.fx * p.width) / 100),
      top: p.top + Math.round((spec.fy * p.height) / 100),
      width: Math.round((spec.fw * p.width * spec.scale) / 100),
      height: Math.round((spec.fh * p.height * spec.scale) / 100),
    };
    elements.push(el);
    rects.push(rect);
    depths.push(spec.parent === -1 ? 1 : depths[spec.parent]! + 1);
    rectMap.set(el, rect);
    positions.set(el, spec.position);
  });

  // Children are appended in index order, so a preorder walk by index is document order.
  const preorder: number[] = [];
  const walk = (parent: number): void => {
    s.nodes.forEach((spec, i) => {
      if (spec.parent === parent) {
        preorder.push(i);
        walk(i);
      }
    });
  };
  walk(-1);

  let raster: AreaRaster | null = null;
  const centers: [number, number][] = [];
  let painted: { left: number; top: number; right: number; bottom: number } | null = null;
  const grow = (l: number, t: number, r: number, b: number): void => {
    painted =
      painted === null
        ? { left: l, top: t, right: r, bottom: b }
        : {
            left: Math.min(painted.left, l),
            top: Math.min(painted.top, t),
            right: Math.max(painted.right, r),
            bottom: Math.max(painted.bottom, b),
          };
  };
  if (s.raster !== null) {
    const g = s.raster;
    const mask = new Uint8Array(g.cols * g.rows);
    for (const c of g.paint) {
      for (let j = c.j; j < Math.min(g.rows, c.j + c.h); j++)
        for (let i = c.i; i < Math.min(g.cols, c.i + c.w); i++) mask[j * g.cols + i] = 1;
    }
    const left = s.ref.left + g.ox;
    const top = s.ref.top + g.oy;
    raster = { left, top, cell: g.cell, cols: g.cols, rows: g.rows, mask };
    for (let j = 0; j < g.rows; j++)
      for (let i = 0; i < g.cols; i++) {
        if (mask[j * g.cols + i] !== 1) continue;
        centers.push([left + (i + 0.5) * g.cell, top + (j + 0.5) * g.cell]);
        grow(left + i * g.cell, top + j * g.cell, left + (i + 1) * g.cell, top + (j + 1) * g.cell);
      }
  }
  for (const a of s.arrows)
    grow(Math.min(a.sx, a.ex), Math.min(a.sy, a.ey), Math.max(a.sx, a.ex), Math.max(a.sy, a.ey));

  let bounds: MarkupBox = s.fallbackBounds;
  if (painted !== null) {
    const c: { left: number; top: number; right: number; bottom: number } = painted;
    const [pl, pt, pr, pb] = s.pad;
    const left = c.left - pl;
    const top = c.top - pt;
    bounds = {
      left,
      top,
      right: Math.max(left, c.right + pr),
      bottom: Math.max(top, c.bottom + pb),
    };
  }

  const isExcluded = (el: Element): boolean => el.closest("[data-pinpoint-root]") !== null;
  const calls: { el: Element; x: number; y: number }[] = [];
  const modeOf = new Map(elements.map((el, i) => [el, s.nodes[i]!.anchorMode]));
  const anchorOf = (el: Element, x: number, y: number): Result<Anchor, unknown> => {
    calls.push({ el, x, y });
    const mode = modeOf.get(el) ?? "ok";
    if (mode === "fail") return { ok: false, error: "forced failure" };
    const generated = generateAnchor(el, x, y, { isExcluded });
    if (!generated.ok || mode === "ok") return generated;
    // An Anchor value that `parseAnchorValue` refuses.
    return { ok: true, value: { ...generated.value, relativeX: 1.5 } };
  };

  const env: ContentAnchorEnv = {
    rectOf: (el) => rectMap.get(el) ?? { left: 0, top: 0, width: 0, height: 0 },
    positionOf: (el) => positions.get(el) ?? "static",
    documentSizeOf: () => DOC_SIZE,
    isExcluded,
    anchorOf,
  };

  return {
    reference,
    elements,
    rects,
    depths,
    preorder,
    raster,
    centers,
    bounds,
    env,
    isExcluded,
    calls,
  };
}

// ---------------------------------------------------------------------------------------------
// Independent model

const r4 = (v: number): number => {
  const r = Math.round(v * 10000) / 10000;
  return r === 0 ? 0 : r;
};

interface Expected {
  readonly index: number;
  readonly score: number;
  readonly stable: boolean;
  readonly box: readonly [number, number, number, number];
}

function isStableSpec(spec: NodeSpec): boolean {
  // `data-testid`, `data-review-id`, or a unique ID that does not look generated (4+ digits).
  return spec.stable === "testid" || spec.stable === "reviewid" || spec.stable === "id";
}

function model(s: Scenario, b: Built): Expected[] {
  const ancestorsOf = (i: number): number[] => {
    const out: number[] = [];
    for (let k = s.nodes[i]!.parent; k !== -1; k = s.nodes[k]!.parent) out.push(k);
    return out;
  };
  /** Self or an ancestor below the Reference is excluded or opens a fixed or sticky layer. */
  const skipped = (i: number): boolean =>
    [i, ...ancestorsOf(i)].some((k) => {
      const spec = s.nodes[k]!;
      return spec.excludedRoot || spec.position === "fixed" || spec.position === "sticky";
    });

  const candidates: { index: number; order: number; score: number; box: Expected["box"] }[] = [];
  b.preorder.forEach((i, order) => {
    const spec = s.nodes[i]!;
    const r = b.rects[i]!;
    if (b.depths[i]! > 4 || skipped(i)) return;
    if (!(r.width > 0 && r.height > 0)) return;
    const right = r.left + r.width;
    const bottom = r.top + r.height;
    const overlaps =
      r.left < b.bounds.right &&
      right > b.bounds.left &&
      r.top < b.bounds.bottom &&
      bottom > b.bounds.top;
    if (!overlaps) return;
    if (spec.tag === "main" || r.width * r.height > 0.5 * DOC_AREA) return;
    const box = [
      r4((r.left - s.ref.left) / s.ref.width),
      r4((r.top - s.ref.top) / s.ref.height),
      r4(r.width / s.ref.width),
      r4(r.height / s.ref.height),
    ] as const;
    if (!box.every((v) => v >= -1 && v <= 2) || !(box[2] > 0 && box[3] > 0)) return;
    const inside = (x: number, y: number): boolean =>
      x >= r.left && x <= right && y >= r.top && y <= bottom;
    let score = b.centers.filter(([x, y]) => inside(x, y)).length;
    for (const a of s.arrows) score += Number(inside(a.sx, a.sy)) + Number(inside(a.ex, a.ey));
    if (score > 0) candidates.push({ index: i, order, score, box });
  });

  const best = Math.max(0, ...candidates.map((c) => c.score));
  const ranked = candidates
    .filter((c) => c.score * 4 >= best)
    .map((c) => ({ ...c, stable: isStableSpec(s.nodes[c.index]!) }))
    .sort((x, y) => {
      if (x.stable !== y.stable) return x.stable ? -1 : 1;
      if (x.score !== y.score) return y.score - x.score;
      return x.order - y.order;
    });

  const picks: Expected[] = [];
  for (const c of ranked) {
    if (picks.length === 3) break;
    const anc = ancestorsOf(c.index);
    const related = picks.some(
      (p) => anc.includes(p.index) || ancestorsOf(p.index).includes(c.index),
    );
    if (related) continue;
    if (s.nodes[c.index]!.anchorMode !== "ok") continue;
    const r = b.rects[c.index]!;
    const generated = generateAnchor(
      b.elements[c.index]!,
      r.left + r.width / 2,
      r.top + r.height / 2,
      { isExcluded: b.isExcluded },
    );
    if (!generated.ok || !parseAnchorValue(generated.value).ok) continue;
    picks.push({ index: c.index, score: c.score, stable: c.stable, box: c.box });
  }
  return picks;
}

// ---------------------------------------------------------------------------------------------

describe("Property 9: Content_Anchor selection", () => {
  it("selects at most 3 unrelated, valid Content_Anchors in stable-then-score order", () => {
    fc.assert(
      fc.property(scenarioArb, (s) => {
        const b = build(s);
        expect(isBroad(b.reference, b.env)).toBe(true);

        const picks = selectContentAnchors(
          { reference: b.reference, bounds: b.bounds, raster: b.raster, arrows: s.arrows },
          b.env,
        );

        // Invariants of the property.
        expect(picks.length).toBeLessThanOrEqual(3);
        for (const p of picks) {
          expect(parseAnchorValue(p.contentAnchor.anchor).ok).toBe(true);
          for (const v of p.contentAnchor.box) {
            expect(Number.isFinite(v)).toBe(true);
            expect(v).toBeGreaterThanOrEqual(-1);
            expect(v).toBeLessThanOrEqual(2);
          }
          expect(p.contentAnchor.box[2]).toBeGreaterThan(0);
          expect(p.contentAnchor.box[3]).toBeGreaterThan(0);
          expect(b.isExcluded(p.element)).toBe(false);
          expect(b.reference.contains(p.element) && p.element !== b.reference).toBe(true);
        }
        for (let x = 0; x < picks.length; x++)
          for (let y = 0; y < picks.length; y++)
            if (x !== y) expect(picks[x]!.element.contains(picks[y]!.element)).toBe(false);
        for (let k = 1; k < picks.length; k++) {
          const a = picks[k - 1]!;
          const c = picks[k]!;
          const ordered =
            (a.stable && !c.stable) ||
            (a.stable === c.stable &&
              (a.score > c.score ||
                (a.score === c.score &&
                  (a.element.compareDocumentPosition(c.element) &
                    Node.DOCUMENT_POSITION_FOLLOWING) !==
                    0)));
          expect(ordered).toBe(true);
        }

        // Each Anchor is generated at the element's center.
        for (const p of picks) {
          const r = b.env.rectOf!(p.element);
          const cx = r.left + r.width / 2;
          const cy = r.top + r.height / 2;
          expect(b.calls.some((c) => c.el === p.element && c.x === cx && c.y === cy)).toBe(true);
          const expectedAnchor = generateAnchor(p.element, cx, cy, { isExcluded: b.isExcluded });
          expect(expectedAnchor.ok && expectedAnchor.value).toEqual(p.contentAnchor.anchor);
        }

        // An Area carrying the Content_Anchors is valid.
        if (picks.length > 0) {
          const area = {
            version: 1,
            box: [0, 0, 1, 1],
            shape: [],
            arrows: [[0, 0, 1, 1]],
            contentAnchors: picks.map((p) => p.contentAnchor),
          };
          expect(parseAreaValue(area).ok).toBe(true);
        }

        // Exact agreement with the independent model.
        const expected = model(s, b);
        expect(
          picks.map((p) => ({
            index: b.elements.indexOf(p.element),
            score: p.score,
            stable: p.stable,
            box: [...p.contentAnchor.box],
          })),
        ).toEqual(expected.map((e) => ({ ...e, box: [...e.box] })));
      }),
      RUNS,
    );
  });
});
