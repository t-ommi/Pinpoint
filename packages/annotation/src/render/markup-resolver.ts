// MarkupResolver: places a stored Area in viewport pixels (design "MarkupResolver"; Req 7.3,
// 8.3, 8.4, 15.9, 19.4, 19.5, 19.6).
//
// `placeArea` is pure: it takes the live Reference box, the live Content_Anchor boxes and the
// Reference element's visible box as plain rectangles, so property tests can run on synthetic
// data. `placeAreaOn` and `visibleBoxOf` are thin DOM defaults that read those rectangles, and
// `resolveContentAnchors` resolves Content_Anchors in stored order with an injected resolver,
// such as the FeedbackStore's `resolve`.
import type { Anchor, AreaBox, AreaV1 } from "@pinpoint/shared";
import type { Point, Rect } from "../anchor-generator";
import { domParentOf, domRectOf, type ParentOf, type ReferenceRectOf } from "../area/reference";

/** Content_Anchor maps placing `box`'s top-left further apart than this mark the Area Moved (Req 19.6, assumed). */
export const MOVED_THRESHOLD_PX = 32;

/** A placed Area: maps Area fractions to viewport px. */
export interface AreaPlacement {
  /** Maps a point in Reference fractions, such as a polygon vertex or Arrow endpoint, to px. */
  toPx(x: number, y: number): Point;
  /** `area.box` mapped to px; its top-left is where the Area Pin goes (Req 7.2). */
  readonly box: Rect;
  /**
   * True when the Area has Content_Anchors and none resolved, or when two resolved
   * Content_Anchors place `box`'s top-left more than 32 px apart (Req 19.5, 19.6).
   */
  readonly moved: boolean;
  /** Index of the Content_Anchor whose map is used, or null for the reference mapping. */
  readonly contentIndex: number | null;
}

/** Null when the placed Area lies entirely outside the Reference element's visible box (Req 8.3). */
export type Placement = AreaPlacement | null;

export interface PlaceAreaOptions {
  /**
   * The Reference element's visible box: its box intersected with its clipping ancestors'
   * boxes. Null means nothing of it is visible. Default: `refRect`.
   */
  readonly visibleRect?: Rect | null;
}

type Map2 = (x: number, y: number) => Point;

/** A live rectangle counts as resolved only with finite values and a positive size. */
function isUsable(rect: Rect | null | undefined): rect is Rect {
  return (
    rect !== null &&
    rect !== undefined &&
    Number.isFinite(rect.left) &&
    Number.isFinite(rect.top) &&
    Number.isFinite(rect.width) &&
    Number.isFinite(rect.height) &&
    rect.width > 0 &&
    rect.height > 0
  );
}

/** The reference mapping: `(ref.left + x·ref.width, ref.top + y·ref.height)` (Req 7.3, 8.4). */
function referenceMap(ref: Rect): Map2 {
  return (x, y) => ({ x: ref.left + x * ref.width, y: ref.top + y * ref.height });
}

/**
 * The affine map from a Content_Anchor's stored box to its live box, scaling x and y separately
 * (Req 19.4). The stored box mapped through the live Reference box gives the element's expected
 * px box; mapping from there to `live` cancels the Reference box out, so the map reads
 * `live.left + (x - bx) / bw · live.width` and the same for y.
 */
function contentMap(stored: AreaBox, live: Rect): Map2 {
  const [bx, by, bw, bh] = stored;
  return (x, y) => ({
    x: live.left + ((x - bx) / bw) * live.width,
    y: live.top + ((y - by) / bh) * live.height,
  });
}

function boxOf(map: Map2, box: AreaBox): Rect {
  const [x, y, w, h] = box;
  const a = map(x, y);
  const b = map(x + w, y + h);
  return {
    left: Math.min(a.x, b.x),
    top: Math.min(a.y, b.y),
    width: Math.abs(b.x - a.x),
    height: Math.abs(b.y - a.y),
  };
}

/** True when the two boxes overlap with a positive area. */
function overlaps(a: Rect, b: Rect): boolean {
  return (
    a.left < b.left + b.width &&
    a.left + a.width > b.left &&
    a.top < b.top + b.height &&
    a.top + a.height > b.top
  );
}

/**
 * Places `area` in viewport px (design "MarkupResolver"):
 *
 * - Without Content_Anchors, the reference mapping onto `refRect` (Req 7.3, 8.4, 15.9).
 * - With Content_Anchors, the affine map of the first one whose entry in `contentRects` is
 *   resolved, from its stored box to that live box (Req 19.4). A null, missing, non-finite or
 *   zero-size entry counts as unresolved.
 * - `moved` is true when no Content_Anchor resolved, in which case the reference mapping is
 *   used (Req 19.5), or when the maps of two resolved Content_Anchors place `area.box`'s
 *   top-left more than 32 px apart (Euclidean distance, Req 19.6).
 * - Returns null when `area.box` mapped through the chosen map does not overlap the
 *   Reference element's visible box (Req 8.3).
 */
export function placeArea(
  area: AreaV1,
  refRect: Rect,
  contentRects: readonly (Rect | null)[],
  options: PlaceAreaOptions = {},
): Placement {
  const anchors = area.contentAnchors ?? [];
  const maps: { index: number; map: Map2 }[] = [];
  anchors.forEach((ca, index) => {
    const live = contentRects[index];
    if (isUsable(live)) maps.push({ index, map: contentMap(ca.box, live) });
  });

  let moved = anchors.length > 0 && maps.length === 0;
  if (maps.length > 1) {
    const [x, y] = area.box;
    const corners = maps.map((m) => m.map(x, y));
    moved = corners.some((p, i) =>
      corners.some((q, j) => j > i && Math.hypot(p.x - q.x, p.y - q.y) > MOVED_THRESHOLD_PX),
    );
  }

  const chosen = maps[0];
  const map = chosen?.map ?? referenceMap(refRect);
  const box = boxOf(map, area.box);
  const visible = options.visibleRect === undefined ? refRect : options.visibleRect;
  if (visible === null || !overlaps(box, visible)) return null;
  return { toPx: map, box, moved, contentIndex: chosen?.index ?? null };
}

// ---------------------------------------------------------------------------------------------
// Resolution and DOM defaults

/**
 * Resolves `area`'s Content_Anchors in stored order with `resolve`, one entry per
 * Content_Anchor, null where it does not resolve (Req 19.4). `[]` without Content_Anchors.
 */
export function resolveContentAnchors<T>(
  area: AreaV1,
  resolve: (anchor: Anchor) => T | null,
): (T | null)[] {
  return (area.contentAnchors ?? []).map((ca) => resolve(ca.anchor));
}

/** The overflow and `position` values that decide clipping. */
export interface ClipStyle {
  readonly overflowX: string;
  readonly overflowY: string;
  readonly position: string;
}

export type ClipStyleOf = (el: Element) => ClipStyle;

export const domClipStyleOf: ClipStyleOf = (el) => {
  const view = el.ownerDocument.defaultView;
  if (view === null) return { overflowX: "visible", overflowY: "visible", position: "static" };
  const style = view.getComputedStyle(el);
  return { overflowX: style.overflowX, overflowY: style.overflowY, position: style.position };
};

export interface VisibleBoxEnv {
  readonly rectOf?: ReferenceRectOf;
  readonly parentOf?: ParentOf;
  readonly styleOf?: ClipStyleOf;
}

function isViewportScroller(el: Element): boolean {
  const doc = el.ownerDocument;
  return el === doc.documentElement || el === doc.body;
}

/**
 * The visible box of `el`: its box intersected, per axis, with the box of every ancestor whose
 * `overflow-x` or `overflow-y` is not `visible` (Req 8.3). The walk stops above a `fixed`
 * element, because its ancestors do not clip it, and ignores `html` and `body`, whose overflow
 * applies to the viewport. Ancestors clip at their border box here, a slight overestimate of
 * the padding box CSS uses. Returns null when the intersection is empty.
 */
export function visibleBoxOf(el: Element, env: VisibleBoxEnv = {}): Rect | null {
  const rectOf = env.rectOf ?? domRectOf;
  const parentOf = env.parentOf ?? domParentOf;
  const styleOf = env.styleOf ?? domClipStyleOf;
  const own = rectOf(el);
  let left = own.left;
  let top = own.top;
  let right = own.left + own.width;
  let bottom = own.top + own.height;
  let node: Element = el;
  while (styleOf(node).position !== "fixed") {
    const parent = parentOf(node);
    if (parent === null || isViewportScroller(parent)) break;
    const style = styleOf(parent);
    const clipX = style.overflowX !== "visible";
    const clipY = style.overflowY !== "visible";
    if (clipX || clipY) {
      const r = rectOf(parent);
      if (clipX) {
        left = Math.max(left, r.left);
        right = Math.min(right, r.left + r.width);
      }
      if (clipY) {
        top = Math.max(top, r.top);
        bottom = Math.min(bottom, r.top + r.height);
      }
    }
    if (!(right > left && bottom > top)) return null;
    node = parent;
  }
  if (!(right > left && bottom > top)) return null;
  return { left, top, width: right - left, height: bottom - top };
}

export interface PlaceAreaOnEnv extends VisibleBoxEnv {
  /** Whether a resolved target is still in the document. Default: `isConnected`. */
  readonly isConnected?: (el: Element) => boolean;
}

/**
 * `placeArea` for live elements: reads the Reference box, its visible box and the box of each
 * resolved Content_Anchor target. Disconnected targets count as unresolved. Use the result's
 * `toPx` in the PositionLoop frame; call again when a box changes.
 */
export function placeAreaOn(
  area: AreaV1,
  reference: Element,
  contentTargets: readonly (Element | null)[],
  env: PlaceAreaOnEnv = {},
): Placement {
  const rectOf = env.rectOf ?? domRectOf;
  const connected = env.isConnected ?? ((el: Element) => el.isConnected);
  const contentRects = (area.contentAnchors ?? []).map((_, i) => {
    const target = contentTargets[i] ?? null;
    return target !== null && connected(target) ? rectOf(target) : null;
  });
  return placeArea(area, rectOf(reference), contentRects, {
    visibleRect: visibleBoxOf(reference, env),
  });
}
