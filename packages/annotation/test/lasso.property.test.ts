// Feature: lasso-area-tool, Property 6: Lasso classification
// **Validates: Requirements 2.1, 2.2, 2.3**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { MIN_LASSO_EXTENT_PX, classifyLasso } from "../src/paint/lasso";

const RUNS = { numRuns: 200 };

const coord = fc.integer({ min: -600, max: 600 });
const flat = (pts: ReadonlyArray<readonly [number, number]>): number[] =>
  pts.flatMap(([x, y]) => [x, y]);
const extents = (pts: readonly number[]) => {
  const xs = pts.filter((_, i) => i % 2 === 0);
  const ys = pts.filter((_, i) => i % 2 === 1);
  return { w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
};

// Any point list, including empty, with fractional coordinates.
const anyPoints = fc
  .array(
    fc.tuple(
      fc.double({ min: -600, max: 600, noNaN: true }),
      fc.double({ min: -600, max: 600, noNaN: true }),
    ),
    {
      maxLength: 60,
    },
  )
  .map(flat);

// Points packed into a box strictly under 8 by 8 px.
const tinyPoints = fc
  .tuple(
    coord,
    coord,
    fc.array(
      fc.tuple(
        fc.double({ min: 0, max: 7.9, noNaN: true }),
        fc.double({ min: 0, max: 7.9, noNaN: true }),
      ),
      { maxLength: 60 },
    ),
  )
  .map(([ox, oy, offs]) => flat(offs.map(([dx, dy]) => [ox + dx, oy + dy] as const)));

// Collinear integer points along a line (exact arithmetic), with a bounding box of at least 8 px.
const collinearPoints = fc
  .tuple(
    coord,
    coord,
    fc.integer({ min: -5, max: 5 }),
    fc.integer({ min: -5, max: 5 }),
    fc.array(fc.integer({ min: -100, max: 100 }), { minLength: 3, maxLength: 40 }),
  )
  .filter(([, , dx, dy]) => dx !== 0 || dy !== 0)
  .map(([ox, oy, dx, dy, ks]) => flat(ks.map((k) => [ox + k * dx, oy + k * dy] as const)))
  .filter((pts) => {
    const { w, h } = extents(pts);
    return w >= MIN_LASSO_EXTENT_PX || h >= MIN_LASSO_EXTENT_PX;
  });

// Non-degenerate shapes with a large bounding box: rectangles and non-collinear triangles.
const filledPoints = fc.oneof(
  fc
    .tuple(coord, coord, fc.integer({ min: 8, max: 400 }), fc.integer({ min: 1, max: 400 }))
    .map(([x, y, w, h]) =>
      flat([
        [x, y],
        [x + w, y],
        [x + w, y + h],
        [x, y + h],
      ]),
    ),
  fc
    .tuple(coord, coord, coord, coord, coord, coord)
    .filter(([ax, ay, bx, by, cx, cy]) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax) !== 0)
    .map(([ax, ay, bx, by, cx, cy]) =>
      flat([
        [ax, ay],
        [bx, by],
        [cx, cy],
      ]),
    )
    .filter((pts) => {
      const { w, h } = extents(pts);
      return w >= MIN_LASSO_EXTENT_PX || h >= MIN_LASSO_EXTENT_PX;
    }),
);

describe("Feature: lasso-area-tool, Property 6: Lasso classification", () => {
  it("is tiny exactly when the bounding box is under 8 by 8 px", () => {
    fc.assert(
      fc.property(anyPoints, (pts) => {
        const tiny =
          pts.length === 0 ||
          (extents(pts).w < MIN_LASSO_EXTENT_PX && extents(pts).h < MIN_LASSO_EXTENT_PX);
        expect(classifyLasso(pts) === "tiny").toBe(tiny);
      }),
      RUNS,
    );
  });

  it("classifies any point list inside a box under 8 by 8 px as tiny", () => {
    fc.assert(
      fc.property(tinyPoints, (pts) => {
        expect(classifyLasso(pts)).toBe("tiny");
      }),
      RUNS,
    );
  });

  it("classifies collinear paths with a large bounding box as degenerate", () => {
    fc.assert(
      fc.property(collinearPoints, (pts) => {
        expect(classifyLasso(pts)).toBe("degenerate");
      }),
      RUNS,
    );
  });

  it("classifies filled shapes with a large bounding box as accepted", () => {
    fc.assert(
      fc.property(filledPoints, (pts) => {
        expect(classifyLasso(pts)).toBe("accepted");
      }),
      RUNS,
    );
  });

  it("returns tiny for an empty path and degenerate for a repeated far point pair", () => {
    expect(classifyLasso([])).toBe("tiny");
    expect(classifyLasso([0, 0, 20, 0, 0, 0])).toBe("degenerate");
  });
});
