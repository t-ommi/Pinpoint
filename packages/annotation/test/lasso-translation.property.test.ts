// Feature: lasso-area-tool, Property 5: Host translation invariance
// **Validates: Requirements 4.8**
//
// A lasso Stroke stores its points relative to its host box. Translating the host box and the
// Reference box by the same amount (a scroll, or a move of a nested scroller) must leave the Area
// fractions unchanged. The raster grid starts at the painted bounds in viewport px, so float
// rounding can move a cell boundary after a translation; the two Areas are therefore compared in
// Reference px within the sum of their reported error bounds rather than bit for bit. A missed or
// doubled host offset moves the shape by the full translation and fails this check.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { computeArea, type ComputeAreaInput } from "../src/area/compute-area";

const RUNS = { numRuns: 100 };
const REF_SIZE = 600;

// Star-shaped (simple) polygon around (200, 200): sorted unique angles, radius 20 to 150, with a
// fractional offset per coordinate. Points are relative to the host box.
const lassoPoints: fc.Arbitrary<number[]> = fc
  .tuple(
    fc.uniqueArray(fc.integer({ min: 0, max: 359 }), { minLength: 5, maxLength: 12 }),
    fc.array(fc.integer({ min: 20, max: 150 }), { minLength: 12, maxLength: 12 }),
    fc.array(fc.double({ min: 0, max: 0.99, noNaN: true }), { minLength: 24, maxLength: 24 }),
  )
  .map(([angles, radii, jitter]) => {
    const sorted = [...angles].sort((a, b) => a - b);
    return sorted.flatMap((deg, i) => {
      const t = (deg * Math.PI) / 180;
      return [
        Math.round(200 + radii[i]! * Math.cos(t)) + jitter[2 * i]!,
        Math.round(200 + radii[i]! * Math.sin(t)) + jitter[2 * i + 1]!,
      ];
    });
  });

const offset = fc.record({
  x: fc.integer({ min: -500, max: 500 }),
  y: fc.integer({ min: -500, max: 500 }),
});
const translation = fc.record({
  dx: fc.integer({ min: -3000, max: 3000 }),
  dy: fc.integer({ min: -3000, max: 3000 }),
});

interface Box {
  readonly left: number;
  readonly top: number;
}

/** What the AreaBuilder does: host-relative points to viewport px, then `computeArea`. */
function areaFor(rel: readonly number[], host: Box, ref: Box) {
  const points = rel.map((v, k) => v + (k % 2 === 0 ? host.left : host.top));
  const input: ComputeAreaInput = {
    strokes: [{ points, brush: 0, shape: "lasso" }],
    arrows: [],
    basePolygons: [],
    rects: [],
  };
  return computeArea(input, { left: ref.left, top: ref.top, width: REF_SIZE, height: REF_SIZE });
}

type Seg = readonly [number, number, number, number];

/** Polygon edges in Reference px. */
function edges(shape: readonly (readonly number[])[]): Seg[] {
  const out: Seg[] = [];
  for (const poly of shape) {
    const n = poly.length / 2;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      out.push([
        poly[2 * i]! * REF_SIZE,
        poly[2 * i + 1]! * REF_SIZE,
        poly[2 * j]! * REF_SIZE,
        poly[2 * j + 1]! * REF_SIZE,
      ]);
    }
  }
  return out;
}

function distToSeg(px: number, py: number, [ax, ay, bx, by]: Seg): number {
  const vx = bx - ax;
  const vy = by - ay;
  const len2 = vx * vx + vy * vy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / len2));
  return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
}

/** Largest distance from a vertex of `from` to the outline of `to`, in Reference px. */
function directedDistance(from: readonly (readonly number[])[], to: Seg[]): number {
  let worst = 0;
  for (const poly of from) {
    for (let i = 0; i < poly.length; i += 2) {
      const x = poly[i]! * REF_SIZE;
      const y = poly[i + 1]! * REF_SIZE;
      worst = Math.max(worst, Math.min(...to.map((s) => distToSeg(x, y, s))));
    }
  }
  return worst;
}

describe("Feature: lasso-area-tool, Property 5: Host translation invariance", () => {
  it("keeps the Area fractions when the host and Reference boxes translate together", () => {
    fc.assert(
      fc.property(lassoPoints, offset, offset, translation, (rel, host0, refOffset, { dx, dy }) => {
        const host: Box = { left: host0.x, top: host0.y };
        const ref: Box = { left: host0.x + refOffset.x / 10, top: host0.y + refOffset.y / 10 };
        const a = areaFor(rel, host, ref);
        const b = areaFor(
          rel,
          { left: host.left + dx, top: host.top + dy },
          { left: ref.left + dx, top: ref.top + dy },
        );
        expect(a.ok).toBe(true);
        expect(b.ok).toBe(true);
        if (!a.ok || !b.ok) return;
        const tol = a.value.errorBoundPx + b.value.errorBoundPx;
        const boxA = a.value.area.box;
        const boxB = b.value.area.box;
        for (let k = 0; k < boxA.length; k++) {
          expect(Math.abs(boxB[k]! - boxA[k]!) * REF_SIZE).toBeLessThanOrEqual(tol);
        }
        const shapeA = a.value.area.shape;
        const shapeB = b.value.area.shape;
        expect(shapeA.length).toBeGreaterThan(0);
        expect(shapeB.length).toBeGreaterThan(0);
        expect(directedDistance(shapeB, edges(shapeA))).toBeLessThanOrEqual(tol);
        expect(directedDistance(shapeA, edges(shapeB))).toBeLessThanOrEqual(tol);
      }),
      RUNS,
    );
  });
});
