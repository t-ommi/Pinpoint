// Feature: annotation-tools, Property 10: Content_Anchor placement and the Moved decision
// **Validates: Requirements 19.4, 19.5, 19.6**
//
// For any Area with Content_Anchors and any assignment of resolved or missing live rectangles,
// `placeArea` uses the first resolved Content_Anchor's affine map, and `moved` is true exactly
// when none resolved or when two resolved maps place `box`'s top-left more than 32 px apart.
//
// Two generators feed the same checks:
// - "independent": each Content_Anchor gets an unrelated live rectangle, a null, a missing entry
//   or an unusable rectangle (zero or negative size, NaN, Infinity). The model applies the
//   design's formulas directly.
// - "aligned": every resolved live rectangle is where its stored box lands on a hidden live
//   Reference box, shifted by an integer jitter. Each map then places `box`'s top-left at the
//   hidden mapping plus its jitter, so the Moved decision reduces to the jitter distances. Exact
//   32 px distances are excluded, as floating-point error decides them either way.
import { MAX_CONTENT_ANCHORS, type AreaV1, type ContentAnchor } from "@pinpoint/shared";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { areaGeometryArb, contentAnchorArb } from "../../shared/test/arbitraries/area";
import type { Point, Rect } from "../src/anchor-generator";
import { MOVED_THRESHOLD_PX, placeArea } from "../src/render/markup-resolver";

const RUNS = { numRuns: 200 };

/** Covers every placed box, so the visibility check never returns null here. */
const EVERYWHERE: Rect = { left: -1e12, top: -1e12, width: 2e12, height: 2e12 };

const posArb = fc.double({ min: -500, max: 2000, noNaN: true, noDefaultInfinity: true });
const sizeArb = fc.double({ min: 1, max: 2000, noNaN: true, noDefaultInfinity: true });

const rectArb: fc.Arbitrary<Rect> = fc.record({
  left: posArb,
  top: posArb,
  width: sizeArb,
  height: sizeArb,
});

/** Entries that count as unresolved: null, zero or negative size, or non-finite values. */
const unusableArb: fc.Arbitrary<Rect | null> = fc.oneof(
  fc.constant(null),
  rectArb.map((r) => ({ ...r, width: 0 })),
  rectArb.map((r) => ({ ...r, height: 0 })),
  rectArb.map((r) => ({ ...r, width: -r.width })),
  rectArb.map((r) => ({ ...r, left: Number.NaN })),
  rectArb.map((r) => ({ ...r, height: Number.POSITIVE_INFINITY })),
);

const areaWithContentArb: fc.Arbitrary<AreaV1> = fc
  .tuple(
    areaGeometryArb,
    fc.array(contentAnchorArb, { minLength: 1, maxLength: MAX_CONTENT_ANCHORS }),
  )
  .map(([area, contentAnchors]) => ({ ...area, contentAnchors }));

interface Case {
  readonly area: AreaV1;
  readonly refRect: Rect;
  readonly otherRefRect: Rect;
  /** Possibly shorter than the Content_Anchors; missing entries are unresolved. */
  readonly contentRects: readonly (Rect | null)[];
  /** Aligned mode only: the expected top-left per resolved entry, from the jitter model. */
  readonly expectedCorners?: readonly (Point | null)[];
}

/** Drops trailing entries sometimes, so missing entries are covered too. */
const truncated = <T>(entries: readonly T[]): fc.Arbitrary<readonly T[]> =>
  fc.oneof(
    { weight: 3, arbitrary: fc.constant(entries) },
    { weight: 1, arbitrary: fc.nat({ max: entries.length }).map((n) => entries.slice(0, n)) },
  );

const independentCaseArb: fc.Arbitrary<Case> = areaWithContentArb.chain((area) =>
  fc
    .record({
      refRect: rectArb,
      otherRefRect: rectArb,
      contentRects: fc
        .array(fc.oneof(rectArb, unusableArb), {
          minLength: area.contentAnchors!.length,
          maxLength: area.contentAnchors!.length,
        })
        .chain(truncated),
    })
    .map((rest) => ({ area, ...rest })),
);

const jitterArb = fc.integer({ min: -60, max: 60 });

/** Where `ca.box` lands on the hidden live Reference box `hidden`, shifted by the jitter. */
function alignedRect(ca: ContentAnchor, hidden: Rect, dx: number, dy: number): Rect {
  const [bx, by, bw, bh] = ca.box;
  return {
    left: hidden.left + bx * hidden.width + dx,
    top: hidden.top + by * hidden.height + dy,
    width: bw * hidden.width,
    height: bh * hidden.height,
  };
}

const alignedCaseArb: fc.Arbitrary<Case> = areaWithContentArb
  .chain((area) => {
    const anchors = area.contentAnchors!;
    const entryArb = fc.oneof(
      { weight: 3, arbitrary: fc.tuple(jitterArb, jitterArb) },
      { weight: 1, arbitrary: unusableArb.map((u) => ({ unusable: u })) },
    );
    return fc
      .record({
        hidden: rectArb,
        refRect: rectArb,
        otherRefRect: rectArb,
        entries: fc.array(entryArb, { minLength: anchors.length, maxLength: anchors.length }),
      })
      .map(({ hidden, refRect, otherRefRect, entries }): Case => {
        const [x, y] = area.box;
        const contentRects: (Rect | null)[] = [];
        const expectedCorners: (Point | null)[] = [];
        entries.forEach((entry, i) => {
          if (Array.isArray(entry)) {
            const [dx, dy] = entry;
            contentRects.push(alignedRect(anchors[i]!, hidden, dx, dy));
            expectedCorners.push({
              x: hidden.left + x * hidden.width + dx,
              y: hidden.top + y * hidden.height + dy,
            });
          } else {
            contentRects.push(entry.unusable);
            expectedCorners.push(null);
          }
        });
        return { area, refRect, otherRefRect, contentRects, expectedCorners };
      });
  })
  .filter(({ expectedCorners }) => {
    // Exclude exact 32 px jitter distances (integer jitter keeps squared distances integral).
    const corners = expectedCorners!.filter((p): p is Point => p !== null);
    return corners.every((p, i) =>
      corners.every((q, j) => {
        if (j <= i) return true;
        const d = Math.hypot(p.x - q.x, p.y - q.y);
        return Math.abs(d - MOVED_THRESHOLD_PX) > 1e-3;
      }),
    );
  });

// ---------------------------------------------------------------------------------------------
// Model

function isResolved(r: Rect | null | undefined): r is Rect {
  return (
    r !== null &&
    r !== undefined &&
    [r.left, r.top, r.width, r.height].every(Number.isFinite) &&
    r.width > 0 &&
    r.height > 0
  );
}

const affine =
  (ca: ContentAnchor, live: Rect) =>
  (x: number, y: number): Point => {
    const [bx, by, bw, bh] = ca.box;
    return {
      x: live.left + ((x - bx) / bw) * live.width,
      y: live.top + ((y - by) / bh) * live.height,
    };
  };

const referenceMap =
  (ref: Rect) =>
  (x: number, y: number): Point => ({ x: ref.left + x * ref.width, y: ref.top + y * ref.height });

const close = (actual: number, expected: number): boolean =>
  Math.abs(actual - expected) <= 1e-6 * Math.max(1, Math.abs(expected));

const closePoint = (a: Point, b: Point): boolean => close(a.x, b.x) && close(a.y, b.y);

/** Sample points: `box`'s corners and the first vertex or Arrow endpoint. */
function samplePoints(area: AreaV1): [number, number][] {
  const [x, y, w, h] = area.box;
  const pts: [number, number][] = [
    [x, y],
    [x + w, y + h],
  ];
  const poly = area.shape[0];
  if (poly !== undefined) pts.push([poly[0]!, poly[1]!]);
  const arrow = area.arrows[0];
  if (arrow !== undefined) pts.push([arrow[2], arrow[3]]);
  return pts;
}

function check(c: Case): void {
  const { area, refRect, otherRefRect, contentRects } = c;
  const anchors = area.contentAnchors!;
  const placed = placeArea(area, refRect, contentRects, { visibleRect: EVERYWHERE });
  expect(placed).not.toBeNull();
  if (placed === null) return;

  const resolved = anchors
    .map((ca, index) => ({ ca, index, live: contentRects[index] }))
    .filter((e): e is { ca: ContentAnchor; index: number; live: Rect } => isResolved(e.live));

  // Req 19.4, 19.5: the first resolved Content_Anchor's map, else the reference mapping.
  const first = resolved[0];
  const expectedMap = first === undefined ? referenceMap(refRect) : affine(first.ca, first.live);
  expect(placed.contentIndex).toBe(first === undefined ? null : first.index);
  for (const [x, y] of samplePoints(area)) {
    const got = placed.toPx(x, y);
    const want = expectedMap(x, y);
    if (!closePoint(got, want)) {
      expect.fail(`toPx(${x}, ${y}) = ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
    }
  }

  // Req 19.5, 19.6: moved exactly when none resolved or two maps disagree by more than 32 px.
  const [bx, by] = area.box;
  const corners =
    c.expectedCorners === undefined
      ? resolved.map((e) => affine(e.ca, e.live)(bx, by))
      : c.expectedCorners.filter((p): p is Point => p !== null);
  expect(corners.length).toBe(resolved.length);
  const disagree = corners.some((p, i) =>
    corners.some((q, j) => j > i && Math.hypot(p.x - q.x, p.y - q.y) > MOVED_THRESHOLD_PX),
  );
  expect(placed.moved).toBe(resolved.length === 0 || disagree);

  // In aligned mode the chosen map places `box`'s top-left at the first jitter-shifted corner.
  if (c.expectedCorners !== undefined && first !== undefined) {
    expect(closePoint(placed.toPx(bx, by), corners[0]!)).toBe(true);
  }

  // With a resolved Content_Anchor, the live Reference box has no influence.
  if (first !== undefined) {
    const again = placeArea(area, otherRefRect, contentRects, { visibleRect: EVERYWHERE });
    expect(again).not.toBeNull();
    expect(again!.contentIndex).toBe(placed.contentIndex);
    expect(again!.moved).toBe(placed.moved);
    for (const [x, y] of samplePoints(area)) {
      expect(closePoint(again!.toPx(x, y), placed.toPx(x, y))).toBe(true);
    }
  }
}

describe("Property 10: Content_Anchor placement and the Moved decision", () => {
  it("uses the first resolved map and decides Moved, for independent live rectangles", () => {
    fc.assert(fc.property(independentCaseArb, check), RUNS);
  });

  it("decides Moved from the disagreement of aligned live rectangles", () => {
    fc.assert(fc.property(alignedCaseArb, check), RUNS);
  });
});
