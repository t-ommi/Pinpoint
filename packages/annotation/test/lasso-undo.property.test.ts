// Feature: lasso-area-tool, Property 3: Undo restores the previous region
// **Validates: Requirements 3.1**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { computeArea, type AreaRaster } from "../src/area/compute-area";
import { createMarkupDraft, FLOW, type MarkupDraft } from "../src/paint/markup-draft";

const RUNS = { numRuns: 100 };
const REF = { left: 0, top: 0, width: 800, height: 800 };
const host = {} as Element;

const coord = fc.integer({ min: 20, max: 600 });

// A star-shaped polygon: distinct points sorted by angle around their centroid, with a real
// extent in both axes.
const polygon = fc
  .uniqueArray(fc.tuple(coord, coord), {
    minLength: 3,
    maxLength: 12,
    selector: ([x, y]) => `${x},${y}`,
  })
  .map((pts) => {
    const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
    const cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
    return [...pts]
      .sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx))
      .flatMap(([x, y]) => [x, y]);
  })
  .filter((flat) => {
    const xs = flat.filter((_, i) => i % 2 === 0);
    const ys = flat.filter((_, i) => i % 2 === 1);
    return Math.max(...xs) - Math.min(...xs) >= 20 && Math.max(...ys) - Math.min(...ys) >= 20;
  });

function newDraft(): MarkupDraft {
  return createMarkupDraft(() => ({ left: 0, top: 0 }));
}

/** Draws a lasso with pointer gestures and returns whether it was accepted. */
function drawLasso(draft: MarkupDraft, pts: readonly number[]): boolean {
  if (draft.beginStroke(host, pts[0]!, pts[1]!, FLOW) !== "started") return false;
  for (let i = 2; i < pts.length; i += 2) draft.extendStroke(pts[i]!, pts[i + 1]!);
  return draft.endStroke().kind === "accepted";
}

function rasterKey(draft: MarkupDraft): string {
  const strokes = draft
    .strokes()
    .map((s) => ({ points: [...s.points], brush: s.brush, shape: s.shape as "path" | "lasso" })); // pointer gestures never make rect Strokes
  const result = computeArea({ strokes, arrows: [] }, REF);
  const r: AreaRaster | null = result.ok ? result.value.raster : null;
  return r === null
    ? "none"
    : JSON.stringify([r.left, r.top, r.cols, r.rows, r.cell, Array.from(r.mask)]);
}

function state(draft: MarkupDraft): string {
  const strokes = draft.strokes().map((s) => [s.shape, s.brush, [...s.points]]);
  return JSON.stringify({ strokes, raster: rasterKey(draft) });
}

describe("Property 3: Undo restores the previous region", () => {
  it("adding an accepted lasso and undoing leaves the same Strokes and raster", () => {
    fc.assert(
      fc.property(fc.array(polygon, { maxLength: 6 }), polygon, (existing, added) => {
        const draft = newDraft();
        for (const p of existing) drawLasso(draft, p);
        const before = state(draft);

        if (!drawLasso(draft, added)) return; // rejected lassos change nothing; not this property
        expect(draft.strokes().length).toBeGreaterThan(JSON.parse(before).strokes.length);
        expect(draft.undo()).toBe(true);
        expect(state(draft)).toBe(before);
      }),
      RUNS,
    );
  });

  it("undo after a single square lasso leaves an empty draft", () => {
    const draft = newDraft();
    expect(drawLasso(draft, [20, 20, 120, 20, 120, 120, 20, 120])).toBe(true);
    expect(draft.undo()).toBe(true);
    expect(draft.strokes()).toEqual([]);
    expect(draft.isEmpty()).toBe(true);
  });
});
