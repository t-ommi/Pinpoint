// Feature: annotation-tools, Property 6: Placement follows the Reference element
//
// For any Area and any two reference rectangles R1 and R2, converting pixel points from R1 to
// fractions and placing them in R2 gives `R2.left + (p.x - R1.left) / R1.width * R2.width` (and
// the same for y) within 0.5 px of rounding error, independent of viewport size, for painted
// shapes and Arrow endpoints alike.
//
// **Validates: Requirements 7.3, 8.4, 15.9**
//
// The test draws an Area's geometry as px points in R1 (the Reference box at creation), stores
// them as 4-decimal fractions the way the Area computation does, and places the stored Area in
// R2 (the Reference box later, possibly at another viewport size). Every polygon vertex, Arrow
// endpoint and box edge must land at the formula's px position. A visible box that extends past
// R2, as a larger or smaller viewport around the element would, changes nothing about the
// positions.
import type { AreaBox, AreaV1 } from "@pinpoint/shared";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Point, Rect } from "../src/anchor-generator";
import { placeArea } from "../src/render/markup-resolver";
import { areaArb, round4 } from "../../shared/test/arbitraries/area";

const RUNS = { numRuns: 200 };
const TOLERANCE_PX = 0.5;

/**
 * Reference boxes up to 8000 px wide: 4-decimal rounding moves a fraction by at most 0.00005,
 * which stays under 0.5 px at that size.
 */
const rectArb: fc.Arbitrary<Rect> = fc.record({
  left: fc.double({ min: -5000, max: 5000, noNaN: true, noDefaultInfinity: true }),
  top: fc.double({ min: -5000, max: 5000, noNaN: true, noDefaultInfinity: true }),
  width: fc.double({ min: 1, max: 8000, noNaN: true, noDefaultInfinity: true }),
  height: fc.double({ min: 1, max: 8000, noNaN: true, noDefaultInfinity: true }),
});

/** How far the visible box extends past R2 on each side. */
const marginArb = fc.double({ min: 0, max: 4000, noNaN: true, noDefaultInfinity: true });

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

/** A px point in R1 for the fraction pair (x, y), as drawn at creation. */
const toR1Px = (r1: Rect, x: number, y: number): Point => ({
  x: r1.left + x * r1.width,
  y: r1.top + y * r1.height,
});

/** A px point stored as fractions of R1, as the Area computation stores it. */
const toFraction = (r1: Rect, p: Point): [number, number] => [
  round4(clamp01((p.x - r1.left) / r1.width)),
  round4(clamp01((p.y - r1.top) / r1.height)),
];

/** The formula of Property 6. */
const expected = (r1: Rect, r2: Rect, p: Point): Point => ({
  x: r2.left + ((p.x - r1.left) / r1.width) * r2.width,
  y: r2.top + ((p.y - r1.top) / r1.height) * r2.height,
});

interface Stored {
  readonly area: AreaV1;
  /** The px points of R1 in the order: polygon vertices, then Arrow start and end points. */
  readonly points: { px: Point; frac: [number, number] }[];
  /** `area.box` as px in R1: top-left corner and size. */
  readonly boxPx: { corner: Point; width: number; height: number };
}

/** Draws `source` in R1 and stores it again as R1 fractions, without Content_Anchors. */
function storeFrom(source: AreaV1, r1: Rect): Stored {
  const points: Stored["points"] = [];
  const keep = (x: number, y: number): [number, number] => {
    const px = toR1Px(r1, x, y);
    const frac = toFraction(r1, px);
    points.push({ px, frac });
    return frac;
  };
  const shape = source.shape.map((polygon) => {
    const out: number[] = [];
    for (let i = 0; i < polygon.length; i += 2) out.push(...keep(polygon[i]!, polygon[i + 1]!));
    return out;
  });
  const arrows = source.arrows.map(([sx, sy, ex, ey]) => {
    const [fsx, fsy] = keep(sx, sy);
    const [fex, fey] = keep(ex, ey);
    return [fsx, fsy, fex, fey] as [number, number, number, number];
  });
  const [bx, by, bw, bh] = source.box;
  const corner = toR1Px(r1, bx, by);
  const width = bw * r1.width;
  const height = bh * r1.height;
  const [fbx, fby] = toFraction(r1, corner);
  const box: AreaBox = [fbx, fby, round4(width / r1.width), round4(height / r1.height)];
  return {
    area: { version: 1, box, shape, arrows },
    points,
    boxPx: { corner, width, height },
  };
}

function expectNear(actual: number, want: number): void {
  expect(Math.abs(actual - want)).toBeLessThanOrEqual(TOLERANCE_PX);
}

describe("Property 6: Placement follows the Reference element", () => {
  it("places stored fractions at the R1-to-R2 px mapping, regardless of the viewport", () => {
    let placed = 0;
    fc.assert(
      fc.property(
        areaArb,
        rectArb,
        rectArb,
        fc.tuple(marginArb, marginArb, marginArb, marginArb),
        (source, r1, r2, [ml, mt, mr, mb]) => {
          const { area, points, boxPx } = storeFrom(source, r1);
          const placement = placeArea(area, r2, []);

          // The stored box starts inside [0, 1] with a positive size, so it overlaps R2 exactly
          // when its top-left is not on R2's right or bottom edge.
          const [bx, by] = area.box;
          const overlapsR2 = bx < 1 && by < 1;
          expect(placement !== null).toBe(overlapsR2);
          if (placement === null) return;
          placed += 1;

          expect(placement.moved).toBe(false);
          expect(placement.contentIndex).toBeNull();

          // Painted vertices and Arrow endpoints alike.
          for (const { px, frac } of points) {
            const got = placement.toPx(frac[0], frac[1]);
            const want = expected(r1, r2, px);
            expectNear(got.x, want.x);
            expectNear(got.y, want.y);
          }

          // The box: top-left and far corner follow the same mapping.
          const wantCorner = expected(r1, r2, boxPx.corner);
          const wantFar = expected(r1, r2, {
            x: boxPx.corner.x + boxPx.width,
            y: boxPx.corner.y + boxPx.height,
          });
          expectNear(placement.box.left, wantCorner.x);
          expectNear(placement.box.top, wantCorner.y);
          expectNear(placement.box.left + placement.box.width, wantFar.x);
          expectNear(placement.box.top + placement.box.height, wantFar.y);

          // A visible box around R2 of any size, standing in for a different viewport, gives
          // the same placement.
          const visibleRect: Rect = {
            left: r2.left - ml,
            top: r2.top - mt,
            width: r2.width + ml + mr,
            height: r2.height + mt + mb,
          };
          const other = placeArea(area, r2, [], { visibleRect });
          expect(other).not.toBeNull();
          expect(other!.box).toEqual(placement.box);
          for (const { frac } of points) {
            expect(other!.toPx(frac[0], frac[1])).toEqual(placement.toPx(frac[0], frac[1]));
          }
        },
      ),
      RUNS,
    );
    // Most runs place the Area; only boxes starting on the far edge are outside.
    expect(placed).toBeGreaterThan(RUNS.numRuns / 3);
  });
});
