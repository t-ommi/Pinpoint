// Feature: lasso-area-tool, Property 2: Union of lassos
// **Validates: Requirements 1.4, 6.2**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { computeArea, type AreaRaster, type AreaStrokeInput } from "../src/area/compute-area";

const RUNS = { numRuns: 100 };
const REF = { left: 0, top: 0, width: 800, height: 800 };

// Even integer coordinates keep every raster's cell centers on the same absolute grid
// (odd integers), so rasters with different bounds can be compared cell by cell.
const evenCoord = fc.integer({ min: 10, max: 300 }).map((v) => v * 2);

// A star-shaped polygon: distinct even-integer points sorted by angle around their centroid.
const polygon = fc
  .uniqueArray(fc.tuple(evenCoord, evenCoord), {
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
  // Require a real extent in both axes so the Stroke paints something.
  .filter((flat) => {
    const xs = flat.filter((_, i) => i % 2 === 0);
    const ys = flat.filter((_, i) => i % 2 === 1);
    return Math.max(...xs) - Math.min(...xs) >= 8 && Math.max(...ys) - Math.min(...ys) >= 8;
  });

const lasso = (points: number[]): AreaStrokeInput => ({ points, brush: 0, shape: "lasso" });

/** Absolute cell centers painted in a raster, as "x,y" keys. */
function painted(r: AreaRaster | null): Set<string> {
  const out = new Set<string>();
  if (r === null) return out;
  for (let j = 0; j < r.rows; j++) {
    for (let i = 0; i < r.cols; i++) {
      if (r.mask[j * r.cols + i] === 1) {
        out.add(`${r.left + (i + 0.5) * r.cell},${r.top + (j + 0.5) * r.cell}`);
      }
    }
  }
  return out;
}

function rasterOf(points: number[][]): Set<string> {
  const result = computeArea({ strokes: points.map(lasso), arrows: [] }, REF);
  // A polygon that paints nothing reports too_complex; its raster is empty.
  return result.ok ? painted(result.value.raster) : new Set();
}

describe("Property 2: Union of lassos", () => {
  it("raster of all lassos together equals the cell-wise OR of each lasso's raster", () => {
    fc.assert(
      fc.property(fc.array(polygon, { minLength: 1, maxLength: 5 }), (polys) => {
        const together = rasterOf(polys);
        const union = new Set<string>();
        for (const p of polys) for (const key of rasterOf([p])) union.add(key);
        expect([...together].sort()).toEqual([...union].sort());
      }),
      RUNS,
    );
  });

  it("two overlapping squares give the union of both squares", () => {
    const a = [20, 20, 120, 20, 120, 120, 20, 120];
    const b = [80, 80, 180, 80, 180, 180, 80, 180];
    const together = rasterOf([a, b]);
    const union = new Set([...rasterOf([a]), ...rasterOf([b])]);
    expect(together.size).toBeGreaterThan(0);
    expect(together).toEqual(union);
  });
});
