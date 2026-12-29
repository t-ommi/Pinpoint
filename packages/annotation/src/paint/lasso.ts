// Pure lasso geometry: classification of a finished Lasso_Path and its polygon area.
// `points` is a flat [x0, y0, x1, y1, ...] list in any consistent coordinate space. The path is
// closed implicitly with a straight line from the last point to the first (Req 1.3).

/** Smallest accepted Lasso: its bounding box must reach this size in at least one axis (Req 2.1). */
export const MIN_LASSO_EXTENT_PX = 8;
/** Most points one Lasso_Path keeps (Req 2.5). */
export const MAX_LASSO_POINTS = 2000;

export type LassoClass = "accepted" | "tiny" | "degenerate";

/** Relative tolerance for treating a filled area as zero (floating point noise). */
const AREA_EPSILON = 1e-9;

/** Absolute value of the shoelace area of the closed polygon. Self-crossing lobes may cancel. */
export function polygonArea(points: readonly number[]): number {
  const n = Math.floor(points.length / 2);
  if (n < 3) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    sum += points[2 * i]! * points[2 * j + 1]! - points[2 * j]! * points[2 * i + 1]!;
  }
  return Math.abs(sum) / 2;
}

/**
 * Area of the interior under the even-odd rule. Splits the polygon into horizontal slabs at
 * every vertex and edge crossing, so edges are straight and non-crossing inside a slab and the
 * mid-line width times the slab height is exact.
 */
function evenOddArea(points: readonly number[]): number {
  const n = Math.floor(points.length / 2);
  if (n < 3) return 0;
  const x = (i: number) => points[2 * (i % n)]!;
  const y = (i: number) => points[2 * (i % n) + 1]!;

  const ys: number[] = [];
  for (let i = 0; i < n; i++) ys.push(y(i));
  // Crossings between edges add slab boundaries.
  for (let i = 0; i < n; i++) {
    const ax = x(i),
      ay = y(i),
      bx = x(i + 1),
      by = y(i + 1);
    const dx1 = bx - ax,
      dy1 = by - ay;
    for (let j = i + 1; j < n; j++) {
      const cx = x(j),
        cy = y(j),
        ex = x(j + 1),
        ey = y(j + 1);
      const dx2 = ex - cx,
        dy2 = ey - cy;
      const denom = dx1 * dy2 - dy1 * dx2;
      if (denom === 0) continue;
      const t = ((cx - ax) * dy2 - (cy - ay) * dx2) / denom;
      const u = ((cx - ax) * dy1 - (cy - ay) * dx1) / denom;
      if (t > 0 && t < 1 && u > 0 && u < 1) ys.push(ay + t * dy1);
    }
  }
  ys.sort((a, b) => a - b);

  let area = 0;
  for (let s = 0; s + 1 < ys.length; s++) {
    const y0 = ys[s]!,
      y1 = ys[s + 1]!;
    const h = y1 - y0;
    if (h <= 0) continue;
    const mid = (y0 + y1) / 2;
    const xs: number[] = [];
    for (let i = 0; i < n; i++) {
      const ay = y(i),
        by = y(i + 1);
      if ((ay <= mid && by > mid) || (by <= mid && ay > mid)) {
        xs.push(x(i) + ((mid - ay) / (by - ay)) * (x(i + 1) - x(i)));
      }
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) area += (xs[k + 1]! - xs[k]!) * h;
  }
  return area;
}

/**
 * `tiny`: the bounding box is under 8 by 8 px (Req 2.1, 2.2). `degenerate`: the box is large
 * enough but the even-odd filled area is 0, as for a collinear path (Req 2.3). Otherwise
 * `accepted`.
 */
export function classifyLasso(points: readonly number[]): LassoClass {
  const n = Math.floor(points.length / 2);
  if (n === 0) return "tiny";
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const px = points[2 * i]!,
      py = points[2 * i + 1]!;
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }
  const w = maxX - minX,
    h = maxY - minY;
  if (w < MIN_LASSO_EXTENT_PX && h < MIN_LASSO_EXTENT_PX) return "tiny";
  return evenOddArea(points) <= AREA_EPSILON * w * h ? "degenerate" : "accepted";
}
