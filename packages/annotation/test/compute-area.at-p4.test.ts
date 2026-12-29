// Feature: annotation-tools, Property 4: Computed shapes stay within tolerance
// **Validates: Requirements 5.5, 3.1**
//
// For random Strokes inside a random Reference box, a successful computeArea result covers every
// painted pixel center to within 4 px, and every point of the output region lies within 4 px of
// the painted region, both measured on a 1 px evaluation grid. The stored fractions are rounded to
// 4 decimals (outside the 4 px bound of Req 5.5), so that rounding is added to the bound
// explicitly. `too_complex` is an allowed refusal and is not checked here.
import type { AreaV1 } from "@pinpoint/shared";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Rect } from "../src/anchor-generator";
import { MAX_AREA_ERROR_PX, computeArea, type AreaStrokeInput } from "../src/area/compute-area";

const RUNS = { numRuns: 100 };

/** Reference boxes up to 1200 by 800 px (design "Testing strategy"). */
const refArb: fc.Arbitrary<Rect> = fc.record({
  left: fc.double({ min: 0, max: 400, noNaN: true }),
  top: fc.double({ min: 0, max: 400, noNaN: true }),
  width: fc.double({ min: 100, max: 1200, noNaN: true }),
  height: fc.double({ min: 100, max: 800, noNaN: true }),
});

const unitArb = fc.double({ min: 0, max: 1, noNaN: true });

/** A Stroke in Reference-relative terms: start point in [0, 1]², hand-drawn steps in px. */
const strokeShapeArb = fc.record({
  start: fc.tuple(unitArb, unitArb),
  steps: fc.array(
    fc.tuple(
      fc.double({ min: -80, max: 80, noNaN: true }),
      fc.double({ min: -80, max: 80, noNaN: true }),
    ),
    { minLength: 0, maxLength: 12 },
  ),
  brush: fc.double({ min: 8, max: 48, noNaN: true }),
});

type StrokeShape = typeof strokeShapeArb extends fc.Arbitrary<infer T> ? T : never;

/** Places a Stroke in px with every polyline point inside the Reference box. */
function placeStroke(shape: StrokeShape, ref: Rect): AreaStrokeInput {
  const right = ref.left + ref.width;
  const bottom = ref.top + ref.height;
  let x = ref.left + shape.start[0] * ref.width;
  let y = ref.top + shape.start[1] * ref.height;
  const points = [x, y];
  for (const [dx, dy] of shape.steps) {
    x = Math.min(right, Math.max(ref.left, x + dx));
    y = Math.min(bottom, Math.max(ref.top, y + dy));
    points.push(x, y);
  }
  return { points, brush: shape.brush };
}

const caseArb = refArb.chain((ref) =>
  fc
    .array(strokeShapeArb, { minLength: 1, maxLength: 20 })
    .map((shapes) => ({ ref, strokes: shapes.map((s) => placeStroke(s, ref)) })),
);

// ---------------------------------------------------------------------------------------------
// Measurement on a 1 px grid of pixel centers `(ref.left + i + 0.5, ref.top + j + 0.5)`.

function segDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Calls `fn` for every segment of a Stroke; a single point is a zero-length segment. */
function forSegments(
  s: AreaStrokeInput,
  fn: (ax: number, ay: number, bx: number, by: number) => void,
): void {
  const p = s.points;
  if (p.length < 4) {
    fn(p[0]!, p[1]!, p[0]!, p[1]!);
    return;
  }
  for (let k = 0; k + 3 < p.length; k += 2) fn(p[k]!, p[k + 1]!, p[k + 2]!, p[k + 3]!);
}

/** Exact distance from a point to the painted region of the Strokes (0 inside). */
function strokeDistance(strokes: readonly AreaStrokeInput[], x: number, y: number): number {
  let best = Infinity;
  for (const s of strokes) {
    forSegments(s, (ax, ay, bx, by) => {
      best = Math.min(best, segDist(x, y, ax, ay, bx, by) - s.brush / 2);
    });
  }
  return Math.max(0, best);
}

/** Exact distance from a point outside an even-odd polygon region to its boundary. */
function boundaryDistance(polygons: readonly (readonly number[])[], x: number, y: number): number {
  let best = Infinity;
  for (const poly of polygons) {
    const n = poly.length / 2;
    for (let k = 0, m = n - 1; k < n; m = k++) {
      best = Math.min(
        best,
        segDist(x, y, poly[m * 2]!, poly[m * 2 + 1]!, poly[k * 2]!, poly[k * 2 + 1]!),
      );
    }
  }
  return best;
}

interface Grid {
  readonly x0: number;
  readonly y0: number;
  readonly cols: number;
  readonly rows: number;
}

/** Painted pixel centers (within brush / 2 of a segment), one capsule bounding box at a time. */
function paintedMask(strokes: readonly AreaStrokeInput[], g: Grid): Uint8Array {
  const mask = new Uint8Array(g.cols * g.rows);
  for (const s of strokes) {
    const r = s.brush / 2;
    forSegments(s, (ax, ay, bx, by) => {
      const i0 = Math.max(0, Math.ceil(Math.min(ax, bx) - r - g.x0 - 0.5));
      const i1 = Math.min(g.cols - 1, Math.floor(Math.max(ax, bx) + r - g.x0 - 0.5));
      const j0 = Math.max(0, Math.ceil(Math.min(ay, by) - r - g.y0 - 0.5));
      const j1 = Math.min(g.rows - 1, Math.floor(Math.max(ay, by) + r - g.y0 - 0.5));
      for (let j = j0; j <= j1; j++) {
        const py = g.y0 + j + 0.5;
        for (let i = i0; i <= i1; i++) {
          if (segDist(g.x0 + i + 0.5, py, ax, ay, bx, by) <= r) mask[j * g.cols + i] = 1;
        }
      }
    });
  }
  return mask;
}

/** Pixel centers inside the output polygons with the even-odd rule, by scanline. */
function outputMask(polygons: readonly (readonly number[])[], g: Grid): Uint8Array {
  const mask = new Uint8Array(g.cols * g.rows);
  const crossings: number[] = [];
  for (let j = 0; j < g.rows; j++) {
    const y = g.y0 + j + 0.5;
    crossings.length = 0;
    for (const poly of polygons) {
      const n = poly.length / 2;
      for (let k = 0, m = n - 1; k < n; m = k++) {
        const xk = poly[k * 2]!;
        const yk = poly[k * 2 + 1]!;
        const xm = poly[m * 2]!;
        const ym = poly[m * 2 + 1]!;
        if (yk > y !== ym > y) crossings.push(((xm - xk) * (y - yk)) / (ym - yk) + xk);
      }
    }
    crossings.sort((a, b) => a - b);
    for (let k = 0; k + 1 < crossings.length; k += 2) {
      // Pixel centers strictly right of the entering crossing and left of the leaving one.
      const from = Math.max(0, Math.floor(crossings[k]! - g.x0 - 0.5) + 1);
      const to = Math.min(g.cols - 1, Math.ceil(crossings[k + 1]! - g.x0 - 0.5) - 1);
      for (let i = from; i <= to; i++) mask[j * g.cols + i] = 1;
    }
  }
  return mask;
}

/** Polygons back in px, using the Reference box. */
function toPx(area: AreaV1, ref: Rect): number[][] {
  return area.shape.map((poly) =>
    poly.map((v, k) => (k % 2 === 0 ? ref.left + v * ref.width : ref.top + v * ref.height)),
  );
}

interface Worst {
  distance: number;
  x: number;
  y: number;
  kind: "painted_not_covered" | "output_not_painted" | "none";
}

/** Largest distance between painted pixels and the output region, both ways, on a 1 px grid. */
function maxError(strokes: readonly AreaStrokeInput[], area: AreaV1, ref: Rect): Worst {
  const polygons = toPx(area, ref);
  const g: Grid = {
    x0: ref.left,
    y0: ref.top,
    cols: Math.floor(ref.width),
    rows: Math.floor(ref.height),
  };
  const painted = paintedMask(strokes, g);
  const output = outputMask(polygons, g);
  const worst: Worst = { distance: 0, x: 0, y: 0, kind: "none" };
  for (let j = 0; j < g.rows; j++) {
    for (let i = 0; i < g.cols; i++) {
      const idx = j * g.cols + i;
      if (painted[idx] === output[idx]) continue;
      const x = g.x0 + i + 0.5;
      const y = g.y0 + j + 0.5;
      const isPainted = painted[idx] === 1;
      const d = isPainted ? boundaryDistance(polygons, x, y) : strokeDistance(strokes, x, y);
      if (d > worst.distance) {
        worst.distance = d;
        worst.x = x;
        worst.y = y;
        worst.kind = isPainted ? "painted_not_covered" : "output_not_painted";
      }
    }
  }
  return worst;
}

describe("Property 4: Computed shapes stay within tolerance", () => {
  it("keeps every painted pixel within 4 px of the output region, and the reverse", () => {
    let succeeded = 0;
    fc.assert(
      fc.property(caseArb, ({ ref, strokes }) => {
        const result = computeArea({ strokes, arrows: [] }, ref);
        if (!result.ok) {
          expect(result.error.reason).toBe("too_complex");
          return;
        }
        succeeded += 1;
        const { area, errorBoundPx } = result.value;
        expect(errorBoundPx).toBeLessThanOrEqual(MAX_AREA_ERROR_PX);
        // Rounding each fraction to 4 decimals moves a vertex by at most half a step per axis.
        const rounding = Math.hypot(ref.width, ref.height) * 0.5e-4;
        const worst = maxError(strokes, area, ref);
        expect(
          worst.distance,
          `${worst.kind} at (${worst.x}, ${worst.y}): ${worst.distance} px`,
        ).toBeLessThanOrEqual(MAX_AREA_ERROR_PX + rounding + 1e-9);
      }),
      RUNS,
    );
    // The property must not hold vacuously: most random Markup fits the limits.
    expect(succeeded).toBeGreaterThan(RUNS.numRuns / 2);
  }, 60_000);
});
