// Feature: lasso-area-tool, Property 4: Computed Area is always valid
// **Validates: Requirements 4.4**
import { parseArea, parseAreaValue, printArea } from "@pinpoint/shared";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Rect } from "../src/anchor-generator";
import { computeArea, type AreaStrokeInput, type ComputeAreaInput } from "../src/area/compute-area";

const REF: Rect = { left: 100, top: 50, width: 400, height: 300 };

const px = fc.integer({ min: 20, max: 600 });
const point = fc.tuple(px, px);
const flat = (pts: ReadonlyArray<readonly [number, number]>): number[] =>
  pts.flatMap(([x, y]) => [x, y]);

// Lasso polygons: any 3 to 12 points, so self-intersecting and collinear paths are included.
const lassoStroke: fc.Arbitrary<AreaStrokeInput> = fc
  .array(point, { minLength: 3, maxLength: 12 })
  .map((pts) => ({ points: flat(pts), brush: 0, shape: "lasso" as const }));

const pathStroke: fc.Arbitrary<AreaStrokeInput> = fc
  .tuple(fc.array(point, { minLength: 1, maxLength: 8 }), fc.integer({ min: 4, max: 40 }))
  .map(([pts, brush]) => ({ points: flat(pts), brush, shape: "path" as const }));

const arrow = fc.tuple(px, px, px, px).map(([sx, sy, ex, ey]) => ({ sx, sy, ex, ey }));

const rect: fc.Arbitrary<Rect> = fc
  .tuple(px, px, fc.integer({ min: 4, max: 200 }), fc.integer({ min: 4, max: 200 }))
  .map(([left, top, width, height]) => ({ left, top, width, height }));

const input: fc.Arbitrary<ComputeAreaInput> = fc.record({
  strokes: fc.array(fc.oneof(lassoStroke, lassoStroke, pathStroke), { maxLength: 5 }),
  arrows: fc.array(arrow, { maxLength: 3 }),
  rects: fc.array(rect, { maxLength: 2 }),
});

describe("Feature: lasso-area-tool, Property 4: Computed Area is always valid", () => {
  it("round-trips through printArea and parseArea for every accepted input", () => {
    fc.assert(
      fc.property(input, (inp) => {
        const result = computeArea(inp, REF);
        fc.pre(result.ok);
        if (!result.ok) return;
        const { area } = result.value;
        expect(parseAreaValue(area).ok).toBe(true);
        const parsed = parseArea(printArea(area));
        expect(parsed.ok).toBe(true);
        if (parsed.ok) expect(parsed.value).toEqual(area);
      }),
      { numRuns: 200 },
    );
  });

  it("produces a valid Area for a plain lasso triangle", () => {
    const result = computeArea(
      {
        strokes: [{ points: [100, 100, 300, 100, 200, 250], brush: 0, shape: "lasso" }],
        arrows: [],
      },
      REF,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(parseArea(printArea(result.value.area))).toEqual({
        ok: true,
        value: result.value.area,
      });
    }
  });
});
