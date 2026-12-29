// Feature: lasso-area-tool, Property 1: Lasso fidelity
// **Validates: Requirements 1.3, 4.3**
//
// For a simple polygon of at least 8 by 8 px used as a Lasso_Path, the Area from computeArea has
// a shape within 4 px of the Lasso_Region, and the Lasso_Region lies within 4 px of the shape.
// Measured on a 1 px grid of pixel centers; the 4 decimal rounding of stored fractions is added
// to the bound explicitly. `too_complex` is an allowed refusal, but most cases must succeed.
import type { AreaV1 } from "@pinpoint/shared";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Rect } from "../src/anchor-generator";
import { MAX_AREA_ERROR_PX, computeArea } from "../src/area/compute-area";

const RUNS = { numRuns: 100 };
const ref: Rect = { left: 0, top: 0, width: 400, height: 300 };

/**
 * Star-shaped polygons around a center: vertices at strictly increasing angles, one per angular
 * slot, so the polygon is simple. Radii of at least 6 px with five or more vertices give a
 * bounding box of at least 8 by 8 px (checked in the property as a precondition).
 */
const polygonArb = fc
  .record({
    cx: fc.double({ min: 160, max: 240, noNaN: true }),
    cy: fc.double({ min: 150, max: 160, noNaN: true }),
    slots: fc.array(
      fc.record({
        jitter: fc.double({ min: 0.05, max: 0.95, noNaN: true }),
        radius: fc.double({ min: 6, max: 140, noNaN: true }),
      }),
      { minLength: 5, maxLength: 24 },
    ),
    phase: fc.double({ min: 0, max: Math.PI, noNaN: true }),
  })
  .map(({ cx, cy, slots, phase }) => {
    const n = slots.length;
    const points: number[] = [];
    slots.forEach((s, i) => {
      const angle = phase + ((i + s.jitter) / n) * 2 * Math.PI;
      points.push(cx + s.radius * Math.cos(angle), cy + s.radius * Math.sin(angle));
    });
    return points;
  })
  .filter((points) => {
    const xs = points.filter((_, i) => i % 2 === 0);
    const ys = points.filter((_, i) => i % 2 === 1);
    return Math.max(...xs) - Math.min(...xs) >= 8 && Math.max(...ys) - Math.min(...ys) >= 8;
  })
  .filter(hasNoSubCellFeatures);

/**
 * computeArea rasterizes on a 2 px grid, so features narrower than one cell (thin spikes and slits)
 * may be shortened. The spec bound only covers features at least one cell wide. A vertex whose two
 * edges meet at less than MIN_VERTEX_ANGLE makes a tip narrower than 2 px over more than about 3 px
 * of its length (1 / tan(angle / 2) > 3), so such polygons are excluded. Edges shorter than one
 * cell are excluded as well.
 */
const CELL_PX = 2;
const MIN_VERTEX_ANGLE = 2 * Math.atan(1 / 3);
function hasNoSubCellFeatures(points: readonly number[]): boolean {
  const n = points.length / 2;
  for (let i = 0; i < n; i++) {
    const prev = (i + n - 1) % n;
    const next = (i + 1) % n;
    const ax = points[prev * 2]! - points[i * 2]!;
    const ay = points[prev * 2 + 1]! - points[i * 2 + 1]!;
    const bx = points[next * 2]! - points[i * 2]!;
    const by = points[next * 2 + 1]! - points[i * 2 + 1]!;
    const la = Math.hypot(ax, ay);
    const lb = Math.hypot(bx, by);
    if (la < CELL_PX || lb < CELL_PX) return false;
    const angle = Math.acos(Math.max(-1, Math.min(1, (ax * bx + ay * by) / (la * lb))));
    if (angle < MIN_VERTEX_ANGLE) return false;
  }
  return true;
}

function segDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Distance from a point to the boundary of an even-odd polygon set. */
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

/** Pixel centers `(i + 0.5, j + 0.5)` inside the polygons with the even-odd rule. */
function fillMask(polygons: readonly (readonly number[])[]): Uint8Array {
  const cols = Math.floor(ref.width);
  const rows = Math.floor(ref.height);
  const mask = new Uint8Array(cols * rows);
  const crossings: number[] = [];
  for (let j = 0; j < rows; j++) {
    const y = j + 0.5;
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
      const from = Math.max(0, Math.floor(crossings[k]! - 0.5) + 1);
      const to = Math.min(cols - 1, Math.ceil(crossings[k + 1]! - 0.5) - 1);
      for (let i = from; i <= to; i++) mask[j * cols + i] = 1;
    }
  }
  return mask;
}

function toPx(area: AreaV1): number[][] {
  return area.shape.map((poly) =>
    poly.map((v, k) => (k % 2 === 0 ? ref.left + v * ref.width : ref.top + v * ref.height)),
  );
}

/** Largest distance between the lasso region and the output region, both ways. */
function maxError(lasso: readonly number[], area: AreaV1): { distance: number; where: string } {
  const output = toPx(area);
  const lassoMask = fillMask([lasso]);
  const outMask = fillMask(output);
  const cols = Math.floor(ref.width);
  let worst = { distance: 0, where: "none" };
  for (let idx = 0; idx < lassoMask.length; idx++) {
    if (lassoMask[idx] === outMask[idx]) continue;
    const x = (idx % cols) + 0.5;
    const y = Math.floor(idx / cols) + 0.5;
    // A pixel on one side only is as far from the other region as from the other's boundary.
    const inLasso = lassoMask[idx] === 1;
    const d = inLasso ? boundaryDistance(output, x, y) : boundaryDistance([lasso], x, y);
    if (d > worst.distance) {
      worst = {
        distance: d,
        where: `${inLasso ? "lasso_not_covered" : "output_not_lasso"} (${x}, ${y})`,
      };
    }
  }
  return worst;
}

describe("Property 1: Lasso fidelity", () => {
  it("keeps the output shape and the lasso region within 4 px of each other", () => {
    let succeeded = 0;
    fc.assert(
      fc.property(polygonArb, (lasso) => {
        const result = computeArea(
          { strokes: [{ shape: "lasso", brush: 0, points: lasso }], arrows: [] },
          ref,
        );
        if (!result.ok) {
          expect(result.error.reason).toBe("too_complex");
          return;
        }
        succeeded += 1;
        const { area, errorBoundPx } = result.value;
        expect(errorBoundPx).toBeLessThanOrEqual(MAX_AREA_ERROR_PX);
        const rounding = Math.hypot(ref.width, ref.height) * 0.5e-4;
        const worst = maxError(lasso, area);
        expect(worst.distance, `${worst.where}: ${worst.distance} px`).toBeLessThanOrEqual(
          MAX_AREA_ERROR_PX + rounding + 1e-9,
        );
      }),
      RUNS,
    );
    expect(succeeded).toBeGreaterThan(RUNS.numRuns / 2);
  }, 60_000);
});
