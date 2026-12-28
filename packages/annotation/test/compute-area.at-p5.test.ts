// Feature: annotation-tools, Property 5: Computed Areas are valid or explicitly refused
// **Validates: Requirements 5.3, 5.5, 15.7**
//
// For any draft input, `computeArea` returns either an Area that `parseAreaValue` accepts, within
// the vertex, Arrow and byte limits, whose `box` contains every vertex and Arrow endpoint, or the
// `too_complex` error. `empty` is returned only when the input has no Markup at all, and
// `computeAreaSliced` returns the same result as `computeArea`.
import {
  MAX_AREA_BYTES,
  MAX_ARROWS,
  MAX_POLYGON_VERTICES,
  MIN_POLYGON_VERTICES,
  parseAreaValue,
  printArea,
  utf8ByteLength,
  type AreaV1,
} from "@pinpoint/shared";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Rect } from "../src/anchor-generator";
import {
  MAX_AREA_ERROR_PX,
  computeArea,
  computeAreaSliced,
  type ComputeAreaInput,
  type ComputeAreaResult,
  type SliceScheduler,
} from "../src/area/compute-area";

const RUNS = { numRuns: 150 };
const TIMEOUT_MS = 180_000;
const EPS = 1e-9;

const num = (min: number, max: number) =>
  fc.double({ min, max, noNaN: true, noDefaultInfinity: true });

/** Reference box, sometimes with zero size, sometimes large enough for cells over 2 px. */
const sizeArb = fc.oneof(
  { weight: 1, arbitrary: fc.constant(0) },
  { weight: 12, arbitrary: fc.integer({ min: 1, max: 1600 }) },
  { weight: 2, arbitrary: num(0.5, 6000) },
);
const refArb: fc.Arbitrary<Rect> = fc.record({
  left: fc.oneof(fc.integer({ min: -2000, max: 2000 }), num(-2000, 2000)),
  top: fc.oneof(fc.integer({ min: -2000, max: 2000 }), num(-2000, 2000)),
  width: sizeArb,
  height: sizeArb,
});

/** Positions as fractions of the Reference box, reaching a little outside it. */
const pointArb = fc.tuple(num(-0.2, 1.2), num(-0.2, 1.2));
const stepArb = fc.tuple(num(-0.15, 0.15), num(-0.15, 0.15));
const brushArb = fc.oneof(
  { weight: 6, arbitrary: fc.integer({ min: 8, max: 64 }) },
  { weight: 1, arbitrary: num(0, 80) },
);

interface DraftSpec {
  /** Random-walk polylines. */
  readonly strokes: readonly {
    readonly start: readonly [number, number];
    readonly steps: readonly (readonly [number, number])[];
    readonly brush: number;
  }[];
  /** Single-point Strokes, many of them so the byte and vertex limits are reached. */
  readonly dots: readonly { readonly at: readonly [number, number]; readonly brush: number }[];
  readonly arrows: readonly (readonly [number, number, number, number])[];
  readonly polygons: readonly (readonly (readonly [number, number])[])[];
  readonly rects: readonly {
    readonly u: number;
    readonly v: number;
    readonly w: number;
    readonly h: number;
  }[];
}

const arrowArb = fc.tuple(num(-0.2, 1.2), num(-0.2, 1.2), num(-0.2, 1.2), num(-0.2, 1.2));

const draftArb: fc.Arbitrary<DraftSpec> = fc.record({
  strokes: fc.array(
    fc.record({
      start: pointArb,
      steps: fc.array(stepArb, { maxLength: 20 }),
      brush: brushArb,
    }),
    { maxLength: 6 },
  ),
  dots: fc.oneof(
    { weight: 3, arbitrary: fc.constant([]) },
    {
      weight: 1,
      arbitrary: fc.array(fc.record({ at: pointArb, brush: fc.integer({ min: 8, max: 16 }) }), {
        maxLength: 120,
      }),
    },
  ),
  arrows: fc.oneof(
    { weight: 5, arbitrary: fc.array(arrowArb, { maxLength: 4 }) },
    { weight: 1, arbitrary: fc.array(arrowArb, { minLength: 9, maxLength: 12 }) },
  ),
  polygons: fc.array(fc.array(pointArb, { minLength: 3, maxLength: 24 }), { maxLength: 2 }),
  rects: fc.array(
    fc.record({ u: num(-0.3, 1.1), v: num(-0.3, 1.1), w: num(0, 0.8), h: num(0, 0.8) }),
    { maxLength: 3 },
  ),
});

type CorruptTarget = "ref" | "stroke" | "brush" | "arrow";
interface Corruption {
  readonly value: number;
  readonly target: CorruptTarget;
}
/** Rarely, one number becomes NaN or infinite. */
const corruptionArb: fc.Arbitrary<Corruption | null> = fc.oneof(
  { weight: 9, arbitrary: fc.constant(null) },
  {
    weight: 1,
    arbitrary: fc.record({
      value: fc.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY),
      target: fc.constantFrom<CorruptTarget>("ref", "stroke", "brush", "arrow"),
    }),
  },
);

interface MutableStroke {
  points: number[];
  brush: number;
}
interface MutableArrow {
  sx: number;
  sy: number;
  ex: number;
  ey: number;
}

function buildInput(
  spec: DraftSpec,
  baseRef: Rect,
  corruption: Corruption | null,
): { input: ComputeAreaInput; ref: Rect } {
  const px = (u: number): number => baseRef.left + u * baseRef.width;
  const py = (v: number): number => baseRef.top + v * baseRef.height;

  const strokes: MutableStroke[] = spec.strokes.map((s) => {
    let [u, v] = s.start;
    const points = [px(u), py(v)];
    for (const [du, dv] of s.steps) {
      u += du;
      v += dv;
      points.push(px(u), py(v));
    }
    return { points, brush: s.brush };
  });
  for (const d of spec.dots) strokes.push({ points: [px(d.at[0]), py(d.at[1])], brush: d.brush });

  const arrows: MutableArrow[] = spec.arrows.map(([a, b, c, d]) => ({
    sx: px(a),
    sy: py(b),
    ex: px(c),
    ey: py(d),
  }));
  const basePolygons = spec.polygons.map((poly) => poly.flatMap(([u, v]) => [px(u), py(v)]));
  const rects: Rect[] = spec.rects.map((r) => ({
    left: px(r.u),
    top: py(r.v),
    width: r.w * baseRef.width,
    height: r.h * baseRef.height,
  }));

  const ref = { ...baseRef };
  if (corruption !== null) {
    const { value, target } = corruption;
    if (target === "stroke" && strokes.length > 0) strokes[0]!.points[0] = value;
    else if (target === "brush" && strokes.length > 0) strokes[0]!.brush = value;
    else if (target === "arrow" && arrows.length > 0) arrows[0]!.ey = value;
    else ref.width = value;
  }
  return { input: { strokes, arrows, basePolygons, rects }, ref };
}

/** Markup as `computeArea` counts it: a Stroke point, a 3-vertex polygon, a sized rect, an Arrow. */
function hasPaint(input: ComputeAreaInput): boolean {
  return (
    input.strokes.some((s) => s.points.length >= 2) ||
    (input.basePolygons ?? []).some((p) => p.length >= MIN_POLYGON_VERTICES * 2) ||
    (input.rects ?? []).some((r) => r.width > 0 && r.height > 0)
  );
}

function allFinite(input: ComputeAreaInput, ref: Rect): boolean {
  const finite = (values: readonly number[]): boolean => values.every(Number.isFinite);
  return (
    finite([ref.left, ref.top, ref.width, ref.height]) &&
    input.strokes.every((s) => Number.isFinite(s.brush) && finite(s.points)) &&
    input.arrows.every((a) => finite([a.sx, a.sy, a.ex, a.ey])) &&
    (input.basePolygons ?? []).every(finite) &&
    (input.rects ?? []).every((r) => finite([r.left, r.top, r.width, r.height]))
  );
}

/** A clock that advances on every read, so `computeAreaSliced` defers as often as it can. */
function tickingScheduler(): SliceScheduler {
  let t = 0;
  return { now: () => (t += 1), defer: () => Promise.resolve() };
}

function expectValidArea(area: AreaV1, input: ComputeAreaInput): void {
  const parsed = parseAreaValue(area);
  expect(parsed.ok).toBe(true);
  if (parsed.ok) expect(parsed.value).toEqual(area);

  // Limits (Req 5.3, 5.5).
  expect(utf8ByteLength(printArea(area))).toBeLessThanOrEqual(MAX_AREA_BYTES);
  expect(area.arrows.length).toBeLessThanOrEqual(MAX_ARROWS);
  for (const polygon of area.shape) {
    expect(polygon.length % 2).toBe(0);
    expect(polygon.length).toBeGreaterThanOrEqual(MIN_POLYGON_VERTICES * 2);
    expect(polygon.length).toBeLessThanOrEqual(MAX_POLYGON_VERTICES * 2);
  }
  // One Area from all Markup (Req 15.7): every Arrow is kept.
  expect(area.arrows.length).toBe(input.arrows.length);

  // The box contains every vertex and every Arrow endpoint.
  const [x, y, w, h] = area.box;
  expect(w).toBeGreaterThan(0);
  expect(h).toBeGreaterThan(0);
  for (const values of [...area.shape, ...area.arrows]) {
    for (let k = 0; k + 1 < values.length; k += 2) {
      expect(values[k]!).toBeGreaterThanOrEqual(x - EPS);
      expect(values[k]!).toBeLessThanOrEqual(x + w + EPS);
      expect(values[k + 1]!).toBeGreaterThanOrEqual(y - EPS);
      expect(values[k + 1]!).toBeLessThanOrEqual(y + h + EPS);
    }
  }
}

describe("Property 5: Computed Areas are valid or explicitly refused", () => {
  it(
    "returns a valid Area within the limits or too_complex, the same when time-sliced",
    async () => {
      let paintedOk = 0;
      let arrowOnlyOk = 0;
      let refused = 0;
      await fc.assert(
        fc.asyncProperty(draftArb, refArb, corruptionArb, async (spec, baseRef, corruption) => {
          const { input, ref } = buildInput(spec, baseRef, corruption);
          const painted = hasPaint(input);
          fc.pre(painted || input.arrows.length > 0);

          const result: ComputeAreaResult = computeArea(input, ref);
          const sliced = await computeAreaSliced(input, ref, tickingScheduler(), 1);
          expect(sliced).toEqual(result);

          const mustRefuse =
            !allFinite(input, ref) ||
            !(ref.width > 0 && ref.height > 0) ||
            input.arrows.length > MAX_ARROWS;

          if (!result.ok) {
            expect(result.error.reason).toBe("too_complex");
            // Valid Arrow-only Markup never needs a refusal.
            if (!mustRefuse) expect(painted).toBe(true);
            refused += 1;
            return;
          }
          expect(mustRefuse).toBe(false);
          expectValidArea(result.value.area, input);
          expect(result.value.errorBoundPx).toBeGreaterThan(0);
          expect(result.value.errorBoundPx).toBeLessThanOrEqual(MAX_AREA_ERROR_PX);
          if (painted) paintedOk += 1;
          else arrowOnlyOk += 1;
        }),
        RUNS,
      );
      // The generators reach successful painted Areas as well as refusals.
      expect(paintedOk).toBeGreaterThan(0);
      expect(refused).toBeGreaterThan(0);
      expect(paintedOk + arrowOnlyOk + refused).toBe(RUNS.numRuns);
    },
    TIMEOUT_MS,
  );

  it("returns empty only for input with no Markup, whatever the Reference box", () => {
    const anyNumber = fc.oneof(
      num(-5000, 5000),
      fc.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, 0),
    );
    const emptyInputArb: fc.Arbitrary<ComputeAreaInput> = fc.record({
      strokes: fc.array(fc.record({ points: fc.constant([]), brush: brushArb }), {
        maxLength: 3,
      }),
      arrows: fc.constant([]),
      basePolygons: fc.array(
        fc.array(num(-500, 500), { maxLength: MIN_POLYGON_VERTICES * 2 - 1 }),
        { maxLength: 2 },
      ),
      rects: fc.array(
        fc.oneof(
          fc.record({ left: anyNumber, top: anyNumber, width: fc.constant(0), height: anyNumber }),
          fc.record({ left: anyNumber, top: anyNumber, width: anyNumber, height: num(-50, 0) }),
        ),
        { maxLength: 2 },
      ),
    });
    const anyRefArb = fc.record({
      left: anyNumber,
      top: anyNumber,
      width: anyNumber,
      height: anyNumber,
    });
    fc.assert(
      fc.property(emptyInputArb, anyRefArb, (input, ref) => {
        expect(computeArea(input, ref)).toEqual({ ok: false, error: { reason: "empty" } });
      }),
      RUNS,
    );
  });
});
