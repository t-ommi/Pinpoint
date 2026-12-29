// computeArea: raster, contours with holes, simplification, limits and time slicing
// (Req 5.5, 12.1, 15.7, 15.8, design "computeArea algorithm" and gap 4).
import { MAX_POLYGON_VERTICES, parseAreaValue, type AreaV1 } from "@pinpoint/shared";
import { describe, expect, it } from "vitest";
import type { Rect } from "../src/anchor-generator";
import {
  MAX_AREA_ERROR_PX,
  computeArea,
  computeAreaSliced,
  gridCellSize,
  type AreaStrokeInput,
  type ComputeAreaInput,
  type ComputedArea,
} from "../src/area/compute-area";

const REF: Rect = { left: 100, top: 50, width: 400, height: 300 };

function ok(input: ComputeAreaInput, ref: Rect = REF): ComputedArea {
  const result = computeArea(input, ref);
  if (!result.ok) throw new Error(`computeArea failed: ${result.error.reason}`);
  expect(parseAreaValue(result.value.area).ok).toBe(true);
  expectBoxContainsAll(result.value.area);
  return result.value;
}

function expectBoxContainsAll(area: AreaV1): void {
  const [x, y, w, h] = area.box;
  const eps = 1e-9;
  for (const values of [...area.shape, ...area.arrows]) {
    for (let k = 0; k < values.length; k += 2) {
      expect(values[k]!).toBeGreaterThanOrEqual(x - eps);
      expect(values[k]!).toBeLessThanOrEqual(x + w + eps);
      expect(values[k + 1]!).toBeGreaterThanOrEqual(y - eps);
      expect(values[k + 1]!).toBeLessThanOrEqual(y + h + eps);
    }
  }
}

/** Polygons back in px, using the Reference box. */
function toPx(area: AreaV1, ref: Rect): number[][] {
  return area.shape.map((poly) =>
    poly.map((v, k) => (k % 2 === 0 ? ref.left + v * ref.width : ref.top + v * ref.height)),
  );
}

function insideEvenOdd(polygons: readonly (readonly number[])[], x: number, y: number): boolean {
  let inside = false;
  for (const poly of polygons) {
    const n = poly.length / 2;
    for (let k = 0, m = n - 1; k < n; m = k++) {
      const xk = poly[k * 2]!;
      const yk = poly[k * 2 + 1]!;
      const xm = poly[m * 2]!;
      const ym = poly[m * 2 + 1]!;
      if (yk > y !== ym > y && x < ((xm - xk) * (y - yk)) / (ym - yk) + xk) inside = !inside;
    }
  }
  return inside;
}

function segDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Exact distance from a point to the painted region of the Strokes (0 inside). */
function strokeDistance(strokes: readonly AreaStrokeInput[], x: number, y: number): number {
  let best = Infinity;
  for (const s of strokes) {
    const p = s.points;
    const last = Math.max(0, p.length - 4);
    for (let k = 0; k <= last; k += 2) {
      const bx = p[k + 2] ?? p[k]!;
      const by = p[k + 3] ?? p[k + 1]!;
      best = Math.min(best, segDist(x, y, p[k]!, p[k + 1]!, bx, by) - s.brush / 2);
    }
  }
  return Math.max(0, best);
}

/** Exact distance from a point to an even-odd polygon region (0 inside). */
function regionDistance(polygons: readonly (readonly number[])[], x: number, y: number): number {
  if (insideEvenOdd(polygons, x, y)) return 0;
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

/** Largest distance between painted pixels and the output region, both ways, on a 1 px grid. */
function maxError(strokes: readonly AreaStrokeInput[], area: AreaV1, ref: Rect): number {
  const polygons = toPx(area, ref);
  let worst = 0;
  for (let y = ref.top + 0.5; y < ref.top + ref.height; y += 1) {
    for (let x = ref.left + 0.5; x < ref.left + ref.width; x += 1) {
      const painted = strokeDistance(strokes, x, y) === 0;
      const output = insideEvenOdd(polygons, x, y);
      if (painted && !output) worst = Math.max(worst, regionDistance(polygons, x, y));
      if (output && !painted) worst = Math.max(worst, strokeDistance(strokes, x, y));
    }
  }
  return worst;
}

function circle(cx: number, cy: number, r: number, steps: number): number[] {
  const points: number[] = [];
  for (let k = 0; k <= steps; k++) {
    const a = (k / steps) * Math.PI * 2;
    points.push(cx + r * Math.cos(a), cy + r * Math.sin(a));
  }
  return points;
}

describe("computeArea", () => {
  it("reports empty input", () => {
    expect(computeArea({ strokes: [], arrows: [] }, REF)).toEqual({
      ok: false,
      error: { reason: "empty" },
    });
  });

  it("turns a single dot into one polygon around it within the error bound", () => {
    const strokes = [{ points: [300, 200], brush: 24 }];
    const { area, raster, errorBoundPx } = ok({ strokes, arrows: [] });
    expect(area.shape).toHaveLength(1);
    expect(area.arrows).toEqual([]);
    expect(raster?.cell).toBe(2);
    expect(errorBoundPx).toBeLessThanOrEqual(MAX_AREA_ERROR_PX);
    for (const [x, y] of chunks(toPx(area, REF)[0]!)) {
      const r = Math.hypot(x - 300, y - 200);
      expect(r).toBeGreaterThan(12 - MAX_AREA_ERROR_PX);
      expect(r).toBeLessThan(12 + MAX_AREA_ERROR_PX);
    }
    expect(maxError(strokes, area, REF)).toBeLessThanOrEqual(MAX_AREA_ERROR_PX);
  });

  it("keeps a closed loop as an outer ring and a hole", () => {
    const strokes = [{ points: circle(300, 200, 80, 64), brush: 16 }];
    const { area } = ok({ strokes, arrows: [] });
    expect(area.shape).toHaveLength(2);
    const polygons = toPx(area, REF);
    expect(insideEvenOdd(polygons, 300, 200)).toBe(false);
    expect(insideEvenOdd(polygons, 380, 200)).toBe(true);
    expect(maxError(strokes, area, REF)).toBeLessThanOrEqual(MAX_AREA_ERROR_PX);
  });

  it("stays within 4 px for a back-and-forth fill crossed by a thin Stroke", () => {
    const points: number[] = [];
    for (let k = 0; k < 8; k++) {
      const y = 120 + k * 18;
      points.push(k % 2 === 0 ? 160 : 420, y, k % 2 === 0 ? 420 : 160, y + 9);
    }
    const strokes = [
      { points, brush: 24 },
      { points: [140, 80, 460, 320], brush: 8 },
    ];
    const { area } = ok({ strokes, arrows: [] });
    for (const poly of area.shape)
      expect(poly.length / 2).toBeLessThanOrEqual(MAX_POLYGON_VERTICES);
    expect(maxError(strokes, area, REF)).toBeLessThanOrEqual(MAX_AREA_ERROR_PX);
  });

  it("fills base polygons with the even-odd rule", () => {
    const outer = [200, 100, 400, 100, 400, 300, 200, 300];
    const inner = [250, 150, 350, 150, 350, 250, 250, 250];
    const { area } = ok({ strokes: [], arrows: [], basePolygons: [outer, inner] });
    expect(area.shape).toHaveLength(2);
    const polygons = toPx(area, REF);
    expect(insideEvenOdd(polygons, 300, 200)).toBe(false);
    expect(insideEvenOdd(polygons, 220, 200)).toBe(true);
    for (const poly of area.shape) expect(poly.length / 2).toBeLessThanOrEqual(8);
  });

  it("fills keyboard rectangles", () => {
    const { area } = ok({
      strokes: [],
      arrows: [],
      rects: [{ left: 180, top: 120, width: 160, height: 96 }],
    });
    expect(area.shape).toHaveLength(1);
    const [x, y, w, h] = area.box;
    expect(x).toBeCloseTo(0.2, 2);
    expect(y).toBeCloseTo(70 / 300, 2);
    expect(w).toBeCloseTo(0.4, 2);
    expect(h).toBeCloseTo(0.32, 2);
  });

  it("stores Arrow-only Markup with an empty shape and a box with the endpoint margin", () => {
    const { area, raster } = ok({ strokes: [], arrows: [{ sx: 140, sy: 90, ex: 300, ey: 250 }] });
    expect(raster).toBeNull();
    expect(area.shape).toEqual([]);
    expect(area.arrows).toEqual([[0.1, 0.1333, 0.5, 0.6667]]);
    expect(area.box).toEqual([0.09, 0.12, 0.42, 0.56]);
  });

  it("rounds to 4 decimals and clamps Markup outside the Reference box", () => {
    const { area } = ok({
      strokes: [{ points: [90, 40, 200, 100], brush: 24 }],
      arrows: [{ sx: 50, sy: 60, ex: 600, ey: 60.123 }],
    });
    for (const values of [...area.shape, ...area.arrows, area.box]) {
      for (const v of values) {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
        expect(Math.round(v * 10000) / 10000).toBe(v);
      }
    }
    expect(area.arrows[0]).toEqual([0, 0.0333, 1, 0.0337]);
  });

  it("refuses Markup that cannot meet the limits within the tolerance (gap 4)", () => {
    const rects: Rect[] = [];
    for (let j = 0; j < 20; j++) {
      for (let i = 0; i < 30; i++)
        rects.push({ left: 110 + i * 12, top: 60 + j * 12, width: 6, height: 6 });
    }
    expect(computeArea({ strokes: [], arrows: [], rects }, REF)).toEqual({
      ok: false,
      error: { reason: "too_complex" },
    });
  });

  it("refuses more than 10 Arrows and an empty Reference box", () => {
    const arrow = { sx: 150, sy: 100, ex: 200, ey: 150 };
    expect(computeArea({ strokes: [], arrows: Array(11).fill(arrow) }, REF).ok).toBe(false);
    expect(
      computeArea({ strokes: [], arrows: [arrow] }, { left: 0, top: 0, width: 0, height: 10 }).ok,
    ).toBe(false);
  });

  it("uses larger cells above 2,000,000 cells", () => {
    expect(gridCellSize(2000, 2000)).toBe(2);
    expect(gridCellSize(4000, 3000)).toBe(3);
    const ref: Rect = { left: 0, top: 0, width: 4200, height: 3200 };
    const { raster } = ok(
      { strokes: [], arrows: [], rects: [{ left: 0, top: 0, width: 4000, height: 3000 }] },
      ref,
    );
    expect(raster?.cell).toBe(3);
    expect((raster?.cols ?? 0) * (raster?.rows ?? 0)).toBeLessThanOrEqual(2_000_000);
  });
});

describe("computeAreaSliced", () => {
  it("returns the synchronous result and defers between slices of at most 8 ms", async () => {
    const strokes = [
      { points: circle(300, 200, 120, 200), brush: 48 },
      { points: [120, 70, 480, 330, 120, 330, 480, 70], brush: 32 },
    ];
    const input: ComputeAreaInput = { strokes, arrows: [{ sx: 150, sy: 100, ex: 250, ey: 120 }] };
    let clock = 0;
    let defers = 0;
    let sliceStart = 0;
    let longest = 0;
    const result = await computeAreaSliced(input, REF, {
      // Every clock read costs 1 ms, so each slice reaches the 8 ms limit after a few steps.
      now: () => (clock += 1),
      defer: () => {
        defers += 1;
        longest = Math.max(longest, clock - sliceStart);
        return Promise.resolve().then(() => {
          sliceStart = clock;
        });
      },
    });
    expect(result).toEqual(computeArea(input, REF));
    expect(defers).toBeGreaterThan(0);
    expect(longest).toBeLessThanOrEqual(9);
  });
});

function chunks(flat: readonly number[]): [number, number][] {
  const out: [number, number][] = [];
  for (let k = 0; k + 1 < flat.length; k += 2) out.push([flat[k]!, flat[k + 1]!]);
  return out;
}
