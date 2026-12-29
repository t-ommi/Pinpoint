// Area shape computation (design "computeArea algorithm", Req 5.5, 12.1, 15.7, 15.8, gap 4).
//
// The Markup is rasterized into a cell grid, traced with marching squares into rings with holes,
// simplified with Ramer-Douglas-Peucker, and converted to fractions of the Reference box. The
// geometry core is a generator that yields at regular work intervals: `computeArea` runs it to
// completion synchronously (for tests and small inputs), and `computeAreaSliced` runs it in time
// slices with a deferral between them, so Done never blocks the main thread for long.
import {
  MAX_AREA_BYTES,
  MAX_ARROWS,
  MAX_POLYGON_VERTICES,
  MIN_POLYGON_VERTICES,
  parseAreaValue,
  printArea,
  utf8ByteLength,
  type AreaArrow,
  type AreaBox,
  type AreaPolygon,
  type AreaV1,
  type Result,
} from "@pinpoint/shared";
import type { Rect } from "../anchor-generator";

/** Raster cell size in px for regions up to `MAX_GRID_CELLS` cells. */
export const BASE_CELL_PX = 2;
/** Above this many cells at `BASE_CELL_PX`, the cell size grows so the grid stays this size. */
export const MAX_GRID_CELLS = 2_000_000;
/** Bound on raster plus simplification error, in px (Req 5.5, assumed). */
export const MAX_AREA_ERROR_PX = 4;
/** First Ramer-Douglas-Peucker tolerance in px; doubled while the limits are not met. */
export const INITIAL_TOLERANCE_PX = 1;
/** Margin around each Arrow endpoint included in the bounding box, in px. */
export const ARROW_MARGIN_PX = 4;
/** Longest time slice of `computeAreaSliced`, in ms (Req 12.1). */
export const AREA_SLICE_MS = 8;
/** Painting outside the Reference box by more than this is not rasterized, in px. */
const CLIP_MARGIN_PX = 8;
/** Units of work (cell tests, contour steps, distance checks) between two yields. */
const WORK_PER_YIELD = 4096;
const STEP = 0.0001;

/** One Stroke: a polyline of flat `[x0, y0, x1, y1, ...]` px points and its brush diameter. */
export interface AreaStrokeInput {
  readonly points: readonly number[];
  readonly brush: number;
  /**
   * `"path"` (default) stamps capsules of diameter `brush` along the polyline. `"lasso"` closes
   * the polyline and fills its interior with the even-odd rule; `brush` is ignored for the fill.
   */
  readonly shape?: "path" | "lasso";
}

/** One Arrow from `(sx, sy)` to `(ex, ey)` in px. */
export interface AreaArrowInput {
  readonly sx: number;
  readonly sy: number;
  readonly ex: number;
  readonly ey: number;
}

/**
 * The Markup to convert, with every coordinate in one px frame (viewport px), the same frame as
 * the Reference box passed next to it. The caller converts host-relative offsets first.
 */
export interface ComputeAreaInput {
  readonly strokes: readonly AreaStrokeInput[];
  readonly arrows: readonly AreaArrowInput[];
  /** Base shape polygons (a stored Area loaded for a Markup_Edit), filled together even-odd. */
  readonly basePolygons?: readonly (readonly number[])[];
  /** Filled rectangles, such as keyboard Markup. */
  readonly rects?: readonly Rect[];
}

/** The painted cell mask. Cell `(i, j)` has its center at `left + (i + 0.5) * cell`, likewise y. */
export interface AreaRaster {
  readonly left: number;
  readonly top: number;
  readonly cell: number;
  readonly cols: number;
  readonly rows: number;
  /** `cols * rows` cells in row order, 1 where the cell center is painted. */
  readonly mask: Uint8Array;
}

export interface ComputedArea {
  readonly area: AreaV1;
  /** The raster the shape was traced from, or null for Arrow-only Markup. */
  readonly raster: AreaRaster | null;
  /** The px error bound used: `cell * sqrt(2) / 2 + tolerance`, at most `MAX_AREA_ERROR_PX`. */
  readonly errorBoundPx: number;
}

/**
 * `empty`: the input has no Stroke, base polygon, rectangle or Arrow.
 * `too_complex`: the shape cannot meet the vertex and byte limits within the error bound, or the
 * input cannot give a valid Area (non-finite numbers, more than `MAX_ARROWS` Arrows, an empty
 * Reference box, or a painted shape that vanishes) (gap 4).
 */
export interface ComputeAreaError {
  readonly reason: "empty" | "too_complex";
}

export type ComputeAreaResult = Result<ComputedArea, ComputeAreaError>;

/** Clock and deferral for `computeAreaSliced`. */
export interface SliceScheduler {
  now(): number;
  defer(): Promise<void>;
}

/** A scheduler on a window's clock and `setTimeout(0)`. */
export function windowScheduler(view: {
  readonly performance: { now(): number };
  setTimeout(handler: () => void, timeout?: number): unknown;
}): SliceScheduler {
  return {
    now: () => view.performance.now(),
    defer: () =>
      new Promise<void>((resolve) => {
        view.setTimeout(resolve, 0);
      }),
  };
}

/** Computes the Area synchronously. Pure: the same input always gives the same result. */
export function computeArea(input: ComputeAreaInput, ref: Rect): ComputeAreaResult {
  const steps = computeAreaSteps(input, ref);
  for (;;) {
    const step = steps.next();
    if (step.done === true) return step.value;
  }
}

/**
 * Computes the same result as `computeArea`, running for at most about `sliceMs` before each
 * deferral (Req 12.1). A slice can overrun by one unit of `WORK_PER_YIELD`, well under 1 ms.
 */
export async function computeAreaSliced(
  input: ComputeAreaInput,
  ref: Rect,
  scheduler: SliceScheduler,
  sliceMs: number = AREA_SLICE_MS,
): Promise<ComputeAreaResult> {
  const steps = computeAreaSteps(input, ref);
  let sliceStart = scheduler.now();
  for (;;) {
    const step = steps.next();
    if (step.done === true) return step.value;
    if (scheduler.now() - sliceStart >= sliceMs) {
      await scheduler.defer();
      sliceStart = scheduler.now();
    }
  }
}

interface Bounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * The Markup bounding box in px: painted geometry including the brush radius, and each Arrow
 * endpoint with `ARROW_MARGIN_PX` around it. Null when the input has no Markup.
 */
export function markupBounds(input: ComputeAreaInput): Bounds | null {
  let out = paintedBounds(input);
  const m = ARROW_MARGIN_PX;
  for (const a of input.arrows) {
    out = extend(out, a.sx - m, a.sy - m, a.sx + m, a.sy + m);
    out = extend(out, a.ex - m, a.ey - m, a.ex + m, a.ey + m);
  }
  return out;
}

function extend(b: Bounds | null, l: number, t: number, r: number, bt: number): Bounds {
  if (b === null) return { left: l, top: t, right: r, bottom: bt };
  b.left = Math.min(b.left, l);
  b.top = Math.min(b.top, t);
  b.right = Math.max(b.right, r);
  b.bottom = Math.max(b.bottom, bt);
  return b;
}

function paintedBounds(input: ComputeAreaInput): Bounds | null {
  let b: Bounds | null = null;
  for (const s of input.strokes) {
    const r = Math.max(0, s.brush) / 2;
    for (let k = 0; k + 1 < s.points.length; k += 2) {
      const x = s.points[k]!;
      const y = s.points[k + 1]!;
      b = extend(b, x - r, y - r, x + r, y + r);
    }
  }
  for (const poly of input.basePolygons ?? []) {
    for (let k = 0; k + 1 < poly.length; k += 2) {
      b = extend(b, poly[k]!, poly[k + 1]!, poly[k]!, poly[k + 1]!);
    }
  }
  for (const rect of input.rects ?? []) {
    b = extend(b, rect.left, rect.top, rect.left + rect.width, rect.top + rect.height);
  }
  return b;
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

function hasPaint(input: ComputeAreaInput): boolean {
  return (
    input.strokes.some((s) =>
      s.shape === "lasso" ? s.points.length >= MIN_POLYGON_VERTICES * 2 : s.points.length >= 2,
    ) ||
    (input.basePolygons ?? []).some((p) => p.length >= MIN_POLYGON_VERTICES * 2) ||
    (input.rects ?? []).some((r) => r.width > 0 && r.height > 0)
  );
}

const tooComplex: ComputeAreaResult = { ok: false, error: { reason: "too_complex" } };

/** Counts work and tells the caller when to yield. */
class Work {
  private units = 0;
  add(n: number): boolean {
    this.units += n;
    if (this.units < WORK_PER_YIELD) return false;
    this.units = 0;
    return true;
  }
}

function* computeAreaSteps(
  input: ComputeAreaInput,
  ref: Rect,
): Generator<void, ComputeAreaResult, void> {
  const painted = hasPaint(input);
  if (!painted && input.arrows.length === 0) return { ok: false, error: { reason: "empty" } };
  if (!allFinite(input, ref) || ref.width <= 0 || ref.height <= 0) return tooComplex;
  if (input.arrows.length > MAX_ARROWS) return tooComplex;
  const work = new Work();

  const arrows = input.arrows.map((a): AreaArrow => [
    fx(a.sx, ref),
    fy(a.sy, ref),
    fx(a.ex, ref),
    fy(a.ey, ref),
  ]);
  const bounds = markupBounds(input)!;

  let raster: AreaRaster | null = null;
  let rings: number[][] = [];
  let cell = BASE_CELL_PX;
  if (painted) {
    const clip = clipBounds(paintedBounds(input)!, ref);
    if (clip !== null) {
      raster = createRaster(clip);
      cell = raster.cell;
      yield* rasterize(raster, input, work);
      rings = yield* traceRings(raster, work);
      const minArea = cell * cell;
      rings = rings
        .map((ring) => clampRing(ring, ref))
        .filter((ring) => Math.abs(ringArea(ring)) >= minArea);
    }
    if (rings.length === 0 && arrows.length === 0) return tooComplex;
  }

  const contourError = (cell * Math.SQRT2) / 2;
  for (
    let tolerance = INITIAL_TOLERANCE_PX;
    contourError + tolerance <= MAX_AREA_ERROR_PX;
    tolerance *= 2
  ) {
    const shape: AreaPolygon[] = [];
    let withinVertexLimit = true;
    for (const ring of rings) {
      const simplified = yield* simplifyRing(ring, tolerance, work);
      const polygon = toFractions(simplified, ref);
      if (polygon === null) continue;
      if (polygon.length > MAX_POLYGON_VERTICES * 2) {
        withinVertexLimit = false;
        break;
      }
      shape.push(polygon);
    }
    if (!withinVertexLimit) continue;
    if (shape.length === 0 && arrows.length === 0) return tooComplex;
    const area: AreaV1 = { version: 1, box: areaBox(bounds, ref, shape, arrows), shape, arrows };
    if (utf8ByteLength(printArea(area)) > MAX_AREA_BYTES) continue;
    // Self-check, so a bug here is an explicit refusal rather than an invalid stored Area.
    if (!parseAreaValue(area).ok) return tooComplex;
    return { ok: true, value: { area, raster, errorBoundPx: contourError + tolerance } };
  }
  return tooComplex;
}

// ---------------------------------------------------------------------------------------------
// Raster

/** The painted bounds limited to the Reference box plus `CLIP_MARGIN_PX`, or null if disjoint. */
function clipBounds(b: Bounds, ref: Rect): Bounds | null {
  const left = Math.max(b.left, ref.left - CLIP_MARGIN_PX);
  const top = Math.max(b.top, ref.top - CLIP_MARGIN_PX);
  const right = Math.min(b.right, ref.left + ref.width + CLIP_MARGIN_PX);
  const bottom = Math.min(b.bottom, ref.top + ref.height + CLIP_MARGIN_PX);
  if (right < left || bottom < top) return null;
  return { left, top, right, bottom };
}

/** Cell size for a `width` by `height` px grid: `BASE_CELL_PX`, or larger above `MAX_GRID_CELLS`. */
export function gridCellSize(width: number, height: number): number {
  const fits = (c: number): boolean =>
    Math.max(1, Math.ceil(width / c)) * Math.max(1, Math.ceil(height / c)) <= MAX_GRID_CELLS;
  let cell = BASE_CELL_PX;
  if (!fits(cell))
    cell = Math.max(BASE_CELL_PX, Math.ceil(Math.sqrt((width * height) / MAX_GRID_CELLS)));
  while (!fits(cell)) cell += 1;
  return cell;
}

function createRaster(b: Bounds): AreaRaster {
  const width = b.right - b.left;
  const height = b.bottom - b.top;
  const cell = gridCellSize(width, height);
  const cols = Math.max(1, Math.ceil(width / cell));
  const rows = Math.max(1, Math.ceil(height / cell));
  return { left: b.left, top: b.top, cell, cols, rows, mask: new Uint8Array(cols * rows) };
}

/** Index range of cells whose centers lie in `[lo, hi]` along one axis. */
function cellRange(
  lo: number,
  hi: number,
  origin: number,
  cell: number,
  count: number,
): [number, number] {
  const first = Math.max(0, Math.ceil((lo - origin) / cell - 0.5));
  const last = Math.min(count - 1, Math.floor((hi - origin) / cell - 0.5));
  return [first, last];
}

function* rasterize(
  raster: AreaRaster,
  input: ComputeAreaInput,
  work: Work,
): Generator<void, void, void> {
  for (const stroke of input.strokes) {
    const p = stroke.points;
    if (stroke.shape === "lasso") {
      // Each lasso is filled on its own (even-odd), then ORed into the shared mask.
      if (p.length >= MIN_POLYGON_VERTICES * 2) yield* paintEvenOdd(raster, [p], work);
      continue;
    }
    const r = Math.max(0, stroke.brush) / 2;
    if (p.length < 2) continue;
    if (p.length < 4) {
      yield* paintCapsule(raster, p[0]!, p[1]!, p[0]!, p[1]!, r, work);
      continue;
    }
    for (let k = 0; k + 3 < p.length; k += 2) {
      yield* paintCapsule(raster, p[k]!, p[k + 1]!, p[k + 2]!, p[k + 3]!, r, work);
    }
  }
  const base = (input.basePolygons ?? []).filter((poly) => poly.length >= MIN_POLYGON_VERTICES * 2);
  if (base.length > 0) yield* paintEvenOdd(raster, base, work);
  for (const rect of input.rects ?? []) {
    yield* paintRect(raster, rect, work);
  }
}

/** Marks every cell whose center is within `r` of the segment from `a` to `b`. */
function* paintCapsule(
  g: AreaRaster,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  r: number,
  work: Work,
): Generator<void, void, void> {
  const [i0, i1] = cellRange(Math.min(ax, bx) - r, Math.max(ax, bx) + r, g.left, g.cell, g.cols);
  const [j0, j1] = cellRange(Math.min(ay, by) - r, Math.max(ay, by) + r, g.top, g.cell, g.rows);
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const r2 = r * r;
  for (let j = j0; j <= j1; j++) {
    const py = g.top + (j + 0.5) * g.cell;
    const row = j * g.cols;
    for (let i = i0; i <= i1; i++) {
      const px = g.left + (i + 0.5) * g.cell;
      let t = len2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / len2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = px - (ax + t * dx);
      const ey = py - (ay + t * dy);
      if (ex * ex + ey * ey <= r2) g.mask[row + i] = 1;
    }
    if (i1 >= i0 && work.add(i1 - i0 + 1)) yield;
  }
}

/** Scanline fill of all polygons together with the even-odd rule. */
function* paintEvenOdd(
  g: AreaRaster,
  polygons: readonly (readonly number[])[],
  work: Work,
): Generator<void, void, void> {
  const crossings: number[] = [];
  for (let j = 0; j < g.rows; j++) {
    const y = g.top + (j + 0.5) * g.cell;
    crossings.length = 0;
    for (const poly of polygons) {
      const n = Math.floor(poly.length / 2);
      for (let k = 0; k < n; k++) {
        const x0 = poly[k * 2]!;
        const y0 = poly[k * 2 + 1]!;
        const m = (k + 1) % n;
        const x1 = poly[m * 2]!;
        const y1 = poly[m * 2 + 1]!;
        if (y0 <= y !== y1 <= y) crossings.push(x0 + ((y - y0) * (x1 - x0)) / (y1 - y0));
      }
      if (work.add(n)) yield;
    }
    crossings.sort((a, b) => a - b);
    const row = j * g.cols;
    for (let k = 0; k + 1 < crossings.length; k += 2) {
      const from = Math.max(0, Math.ceil((crossings[k]! - g.left) / g.cell - 0.5));
      const to = Math.min(g.cols, Math.ceil((crossings[k + 1]! - g.left) / g.cell - 0.5));
      for (let i = from; i < to; i++) g.mask[row + i] = 1;
      if (to > from && work.add(to - from)) yield;
    }
  }
}

function* paintRect(g: AreaRaster, rect: Rect, work: Work): Generator<void, void, void> {
  if (!(rect.width > 0 && rect.height > 0)) return;
  const [i0, i1] = cellRange(rect.left, rect.left + rect.width, g.left, g.cell, g.cols);
  const [j0, j1] = cellRange(rect.top, rect.top + rect.height, g.top, g.cell, g.rows);
  for (let j = j0; j <= j1; j++) {
    g.mask.fill(1, j * g.cols + i0, j * g.cols + i1 + 1);
    if (i1 >= i0 && work.add(i1 - i0 + 1)) yield;
  }
}

// ---------------------------------------------------------------------------------------------
// Marching squares

// Square corners and edge midpoints in unit square coordinates (y down).
// Corner bits: tl = 8, tr = 4, br = 2, bl = 1. Edges: 0 top, 1 right, 2 bottom, 3 left.
const EDGE_POINT = [
  [0.5, 0],
  [1, 0.5],
  [0.5, 1],
  [0, 0.5],
] as const;
const CORNER_POINT = { 8: [0, 0], 4: [1, 0], 2: [1, 1], 1: [0, 1] } as const;
type Corner = keyof typeof CORNER_POINT;

/** Unordered edge pairs per case. Saddles (5, 10) keep diagonal painted corners connected. */
const CASE_EDGES: readonly (readonly [number, number])[][] = [
  [],
  [[3, 2]],
  [[2, 1]],
  [[3, 1]],
  [[0, 1]],
  [
    [0, 3],
    [2, 1],
  ],
  [[0, 2]],
  [[0, 3]],
  [[0, 3]],
  [[0, 2]],
  [
    [0, 1],
    [3, 2],
  ],
  [[0, 1]],
  [[3, 1]],
  [[2, 1]],
  [[3, 2]],
  [],
];

/** The corner a segment's painted side is judged by: the corner both edges share, else top-left. */
function referenceCorner(a: number, b: number): Corner {
  const pair = (x: number, y: number): boolean => (a === x && b === y) || (a === y && b === x);
  if (pair(0, 3)) return 8;
  if (pair(0, 1)) return 4;
  if (pair(1, 2)) return 2;
  if (pair(2, 3)) return 1;
  return 8;
}

/**
 * Directed segments per case, oriented so the painted side is on the same side of every segment.
 * Each boundary edge point then starts exactly one segment and ends exactly one, so the
 * segments link into closed rings.
 */
const CASE_SEGMENTS: readonly (readonly [number, number])[][] = CASE_EDGES.map((pairs, kase) =>
  pairs.map(([a, b]): [number, number] => {
    const corner = referenceCorner(a, b);
    const [ax, ay] = EDGE_POINT[a]!;
    const [bx, by] = EDGE_POINT[b]!;
    const [cx, cy] = CORNER_POINT[corner];
    const cross = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const cornerPainted = (kase & corner) !== 0;
    return cross > 0 === cornerPainted ? [a, b] : [b, a];
  }),
);

/**
 * Traces the boundary between painted and unpainted cell centers into closed rings of px
 * points (flat lists). Outer rings and hole rings come out with opposite orientations.
 */
function* traceRings(g: AreaRaster, work: Work): Generator<void, number[][], void> {
  const stride = g.cols + 2;
  // Padded sample (si, sj) is cell (si - 1, sj - 1); the border samples are unpainted.
  const sample = (si: number, sj: number): number =>
    si < 1 || sj < 1 || si > g.cols || sj > g.rows ? 0 : g.mask[(sj - 1) * g.cols + (si - 1)]!;
  // Edge keys: horizontal edge from sample (i, j) to (i + 1, j) is 2k, vertical edge from (i, j)
  // to (i, j + 1) is 2k + 1, with k = j * stride + i.
  const edgeKey = (i: number, j: number, edge: number): number => {
    switch (edge) {
      case 0:
        return (j * stride + i) * 2;
      case 1:
        return (j * stride + i + 1) * 2 + 1;
      case 2:
        return ((j + 1) * stride + i) * 2;
      default:
        return (j * stride + i) * 2 + 1;
    }
  };
  const next = new Map<number, number>();
  for (let j = 0; j <= g.rows; j++) {
    for (let i = 0; i <= g.cols; i++) {
      const kase =
        (sample(i, j) << 3) |
        (sample(i + 1, j) << 2) |
        (sample(i + 1, j + 1) << 1) |
        sample(i, j + 1);
      for (const [a, b] of CASE_SEGMENTS[kase]!) next.set(edgeKey(i, j, a), edgeKey(i, j, b));
    }
    if (work.add(g.cols + 1)) yield;
  }

  const point = (key: number): [number, number] => {
    const k = key >> 1;
    const i = k % stride;
    const j = (k - i) / stride;
    // Sample (si, sj) has its center at left + (si - 0.5) * cell.
    return (key & 1) === 0
      ? [g.left + i * g.cell, g.top + (j - 0.5) * g.cell]
      : [g.left + (i - 0.5) * g.cell, g.top + j * g.cell];
  };

  const rings: number[][] = [];
  for (const start of next.keys()) {
    if (!next.has(start)) continue;
    const ring: number[] = [];
    let key: number | undefined = start;
    while (key !== undefined) {
      const [x, y] = point(key);
      ring.push(x, y);
      const following: number | undefined = next.get(key);
      next.delete(key);
      key = following === start ? undefined : following;
      if (work.add(1)) yield;
    }
    if (ring.length >= MIN_POLYGON_VERTICES * 2) rings.push(ring);
  }
  return rings;
}

// ---------------------------------------------------------------------------------------------
// Simplification and conversion

/** Signed shoelace area of a flat ring. */
function ringArea(ring: readonly number[]): number {
  const n = ring.length / 2;
  let sum = 0;
  for (let k = 0; k < n; k++) {
    const m = (k + 1) % n;
    sum += ring[k * 2]! * ring[m * 2 + 1]! - ring[m * 2]! * ring[k * 2 + 1]!;
  }
  return sum / 2;
}

/** Clamps every point to the Reference box and drops consecutive duplicates. */
function clampRing(ring: readonly number[], ref: Rect): number[] {
  const right = ref.left + ref.width;
  const bottom = ref.top + ref.height;
  return dedupe(
    ring.map((v, k) =>
      k % 2 === 0 ? Math.min(right, Math.max(ref.left, v)) : Math.min(bottom, Math.max(ref.top, v)),
    ),
  );
}

/** Drops consecutive equal points, including the last point when it equals the first. */
function dedupe(ring: readonly number[]): number[] {
  const out: number[] = [];
  for (let k = 0; k + 1 < ring.length; k += 2) {
    const x = ring[k]!;
    const y = ring[k + 1]!;
    const n = out.length;
    if (n >= 2 && out[n - 2] === x && out[n - 1] === y) continue;
    out.push(x, y);
  }
  while (out.length >= 4 && out[0] === out[out.length - 2] && out[1] === out[out.length - 1]) {
    out.length -= 2;
  }
  return out;
}

function segmentDistance2(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / len2;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const ex = px - (ax + t * dx);
  const ey = py - (ay + t * dy);
  return ex * ex + ey * ey;
}

/**
 * Ramer-Douglas-Peucker on a closed ring: split at the first point and the point farthest from
 * it, and simplify both chains so every removed point is within `tolerance` of the result.
 * Returns at least 3 points, or none when the ring has no extent.
 */
function* simplifyRing(
  ring: readonly number[],
  tolerance: number,
  work: Work,
): Generator<void, number[], void> {
  const n = ring.length / 2;
  if (n < MIN_POLYGON_VERTICES) return [];
  const x = (k: number): number => ring[(k % n) * 2]!;
  const y = (k: number): number => ring[(k % n) * 2 + 1]!;

  let far = 0;
  let farDist = 0;
  for (let k = 1; k < n; k++) {
    const d = (x(k) - x(0)) ** 2 + (y(k) - y(0)) ** 2;
    if (d > farDist) {
      far = k;
      farDist = d;
    }
  }
  if (farDist === 0) return [];

  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[far] = 1;
  const tol2 = tolerance * tolerance;
  // Chains as index ranges; index n is point 0 again.
  const stack: number[] = [0, far, far, n];
  while (stack.length > 0) {
    const b = stack.pop()!;
    const a = stack.pop()!;
    if (b - a < 2) continue;
    let best = -1;
    let bestDist = -1;
    for (let k = a + 1; k < b; k++) {
      const d = segmentDistance2(x(k), y(k), x(a), y(a), x(b), y(b));
      if (d > bestDist) {
        best = k;
        bestDist = d;
      }
    }
    if (work.add(b - a)) yield;
    if (bestDist > tol2) {
      keep[best] = 1;
      stack.push(a, best, best, b);
    }
  }

  if (keep.reduce((sum, v) => sum + v, 0) < MIN_POLYGON_VERTICES) {
    // A thin ring: keep the point farthest from the chord as well, so the ring stays a polygon.
    let best = -1;
    let bestDist = 0;
    for (let k = 1; k < n; k++) {
      if (keep[k] === 1) continue;
      const d = segmentDistance2(x(k), y(k), x(0), y(0), x(far), y(far));
      if (d > bestDist) {
        best = k;
        bestDist = d;
      }
    }
    if (best < 0) return [];
    keep[best] = 1;
  }
  const out: number[] = [];
  for (let k = 0; k < n; k++) if (keep[k] === 1) out.push(x(k), y(k));
  return out;
}

const round4 = (v: number): number => {
  const r = Math.round(v * 10000) / 10000;
  return Object.is(r, -0) ? 0 : r;
};
const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const fx = (px: number, ref: Rect): number => round4(clamp01((px - ref.left) / ref.width));
const fy = (py: number, ref: Rect): number => round4(clamp01((py - ref.top) / ref.height));

/** A px ring as a polygon of rounded fractions, or null when it has no area after rounding. */
function toFractions(ring: readonly number[], ref: Rect): AreaPolygon | null {
  const polygon = dedupe(ring.map((v, k) => (k % 2 === 0 ? fx(v, ref) : fy(v, ref))));
  if (polygon.length < MIN_POLYGON_VERTICES * 2) return null;
  if (ringArea(polygon) === 0) return null;
  return polygon;
}

/** One axis of the box: start rounded down and size rounded up, covering `[min, max]`. */
function boxAxis(min: number, max: number): [number, number] {
  let start = Math.max(0, Math.floor(min * 10000 + 1e-6) / 10000);
  if (start > min) start = Math.max(0, round4(start - STEP));
  let end = Math.min(1, Math.ceil(max * 10000 - 1e-6) / 10000);
  if (end < max) end = Math.min(1, round4(end + STEP));
  let size = round4(end - start);
  if (size < STEP) {
    size = STEP;
    if (start + STEP > 1) start = round4(1 - STEP);
  }
  while (start + size < max && size < 1) size = round4(size + STEP);
  return [start, size];
}

/** The bounding box `bounds` in fractions, widened to contain every vertex and Arrow endpoint. */
function areaBox(
  bounds: Bounds,
  ref: Rect,
  shape: readonly AreaPolygon[],
  arrows: readonly AreaArrow[],
): AreaBox {
  let minX = clamp01((bounds.left - ref.left) / ref.width);
  let maxX = clamp01((bounds.right - ref.left) / ref.width);
  let minY = clamp01((bounds.top - ref.top) / ref.height);
  let maxY = clamp01((bounds.bottom - ref.top) / ref.height);
  const include = (values: readonly number[]): void => {
    for (let k = 0; k + 1 < values.length; k += 2) {
      minX = Math.min(minX, values[k]!);
      maxX = Math.max(maxX, values[k]!);
      minY = Math.min(minY, values[k + 1]!);
      maxY = Math.max(maxY, values[k + 1]!);
    }
  };
  shape.forEach(include);
  arrows.forEach(include);
  const [x, w] = boxAxis(minX, maxX);
  const [y, h] = boxAxis(minY, maxY);
  return [x, y, w, h];
}
