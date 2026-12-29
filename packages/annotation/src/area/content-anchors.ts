// Broad anchor detection and Content_Anchor selection (design "Broad anchors and
// Content_Anchors", Req 19.1, 19.2, 19.3).
//
// The selection reads the tree, boxes, computed `position`, stable attributes and Anchors through
// injected functions, so property tests can run on synthetic trees and boxes. The defaults read
// the DOM and use the Anchor_Generator.
import {
  CONTENT_ANCHOR_BOX_MAX,
  CONTENT_ANCHOR_BOX_MIN,
  MAX_CONTENT_ANCHORS,
  parseAnchorValue,
  type Anchor,
  type AreaBox,
  type ContentAnchor,
  type Result,
} from "@pinpoint/shared";
import {
  computeStableAttributes,
  generateAnchor,
  type IsExcluded,
  type Rect,
} from "../anchor-generator";
import type { AreaArrowInput, AreaRaster } from "./compute-area";
import { domPositionOf, domRectOf, type MarkupBox, type PositionOf } from "./reference";

/** Share of the document's scrollable area above which an element is Broad (glossary, assumed). */
export const BROAD_AREA_SHARE = 0.5;
/** Deepest descendant level of the Reference element considered; children are level 1 (assumed). */
export const MAX_CANDIDATE_DEPTH = 4;
/** Candidates scoring below this share of the best score are dropped (assumed). */
export const MIN_SCORE_SHARE = 0.25;

const BROAD_TAGS = new Set(["html", "body", "main"]);

export type ContentRectOf = (el: Element) => Rect;
export type ChildrenOf = (el: Element) => Iterable<Element>;
/** The document's scrollable size, `documentElement.scrollWidth` by `scrollHeight`. */
export type DocumentSizeOf = (el: Element) => { readonly width: number; readonly height: number };

export const domChildrenOf: ChildrenOf = (el) => Array.from(el.children);

export const domDocumentSizeOf: DocumentSizeOf = (el) => {
  const root = el.ownerDocument.documentElement;
  return { width: root.scrollWidth, height: root.scrollHeight };
};

export interface BroadEnv {
  readonly rectOf?: ContentRectOf;
  readonly documentSizeOf?: DocumentSizeOf;
}

function documentArea(el: Element, documentSizeOf: DocumentSizeOf): number {
  const { width, height } = documentSizeOf(el);
  const area = width * height;
  return Number.isFinite(area) && area > 0 ? area : 0;
}

function isBroadWith(el: Element, rectOf: ContentRectOf, docArea: number): boolean {
  if (BROAD_TAGS.has(el.localName)) return true;
  if (docArea <= 0) return false;
  const r = rectOf(el);
  const area = Math.max(0, r.width) * Math.max(0, r.height);
  return area > BROAD_AREA_SHARE * docArea;
}

/**
 * True when `el` is a Broad_Anchor: `html`, `body` or `main`, or an element whose box covers
 * more than 50% of the document's scrollable area (glossary, Req 19). A document whose size
 * reads as 0 makes only the tag rule apply.
 */
export function isBroad(el: Element, env: BroadEnv = {}): boolean {
  const rectOf = env.rectOf ?? domRectOf;
  const documentSizeOf = env.documentSizeOf ?? domDocumentSizeOf;
  return isBroadWith(el, rectOf, documentArea(el, documentSizeOf));
}

// ---------------------------------------------------------------------------------------------
// Summed-area table

/** Prefix sums of a raster mask: entry `(i, j)` counts painted cells with index below both. */
export interface SummedAreaTable {
  readonly raster: AreaRaster;
  /** `(cols + 1) * (rows + 1)` entries in row order. */
  readonly sums: Uint32Array;
}

export function summedAreaTable(raster: AreaRaster): SummedAreaTable {
  const w = raster.cols + 1;
  const sums = new Uint32Array(w * (raster.rows + 1));
  for (let j = 0; j < raster.rows; j++) {
    let rowSum = 0;
    for (let i = 0; i < raster.cols; i++) {
      rowSum += raster.mask[j * raster.cols + i]!;
      sums[(j + 1) * w + (i + 1)] = sums[j * w + (i + 1)]! + rowSum;
    }
  }
  return { raster, sums };
}

/** Index range of cells whose centers lie in `[lo, hi]` along one axis, as in `computeArea`. */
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

/** The number of painted cells whose centers lie inside `rect`, in O(1). */
export function paintedCellsIn(table: SummedAreaTable, rect: Rect): number {
  const g = table.raster;
  const [i0, i1] = cellRange(rect.left, rect.left + rect.width, g.left, g.cell, g.cols);
  const [j0, j1] = cellRange(rect.top, rect.top + rect.height, g.top, g.cell, g.rows);
  if (i1 < i0 || j1 < j0) return 0;
  const w = g.cols + 1;
  const s = table.sums;
  return (
    s[(j1 + 1) * w + (i1 + 1)]! - s[j0 * w + (i1 + 1)]! - s[(j1 + 1) * w + i0]! + s[j0 * w + i0]!
  );
}

/**
 * A candidate's score: its painted cell count plus one cell's weight for every Arrow endpoint
 * inside its box. For Arrow-only Markup (no raster) only the endpoints count.
 */
export function contentScore(
  table: SummedAreaTable | null,
  arrows: readonly AreaArrowInput[],
  rect: Rect,
): number {
  let score = table === null ? 0 : paintedCellsIn(table, rect);
  const inside = (x: number, y: number): boolean =>
    x >= rect.left && x <= rect.left + rect.width && y >= rect.top && y <= rect.top + rect.height;
  for (const a of arrows) {
    if (inside(a.sx, a.sy)) score += 1;
    if (inside(a.ex, a.ey)) score += 1;
  }
  return score;
}

// ---------------------------------------------------------------------------------------------
// Selection

const round4 = (v: number): number => {
  const r = Math.round(v * 10000) / 10000;
  return Object.is(r, -0) ? 0 : r;
};

/**
 * `rect` as `[x, y, w, h]` fractions of `ref`, rounded to 4 decimal places, or null when a value
 * falls outside [-1, 2] or the size rounds to 0 (Req 19.2, design "Area schema").
 */
export function contentBox(rect: Rect, ref: Rect): AreaBox | null {
  if (!(ref.width > 0 && ref.height > 0)) return null;
  const box: AreaBox = [
    round4((rect.left - ref.left) / ref.width),
    round4((rect.top - ref.top) / ref.height),
    round4(rect.width / ref.width),
    round4(rect.height / ref.height),
  ];
  const inRange = box.every(
    (v) => Number.isFinite(v) && v >= CONTENT_ANCHOR_BOX_MIN && v <= CONTENT_ANCHOR_BOX_MAX,
  );
  return inRange && box[2] > 0 && box[3] > 0 ? box : null;
}

export interface ContentAnchorInput {
  /** The Reference element chosen by `chooseReference`. */
  readonly reference: Element;
  /** The Markup bounding box `B` in viewport px. */
  readonly bounds: MarkupBox;
  /** The painted cell mask from `computeArea`, or null for Arrow-only Markup. */
  readonly raster: AreaRaster | null;
  /** The Arrows in viewport px. */
  readonly arrows: readonly AreaArrowInput[];
}

export interface ContentAnchorEnv extends BroadEnv {
  readonly childrenOf?: ChildrenOf;
  /** Elements in a `fixed` or `sticky` subtree belong to another layer and are skipped. */
  readonly positionOf?: PositionOf;
  /** Elements that are never chosen, such as anything inside the Pinpoint_UI_Root. */
  readonly isExcluded?: IsExcluded;
  /** Whether the Anchor_Generator would set a `stableAttributes` entry for the element. */
  readonly stableOf?: (el: Element) => boolean;
  /** The Anchor of `el` for a point in viewport px. Default: the Anchor_Generator. */
  readonly anchorOf?: (el: Element, x: number, y: number) => Result<Anchor, unknown>;
}

/** One selected Content_Anchor with the facts its order was decided by. */
export interface ContentAnchorPick {
  readonly element: Element;
  readonly score: number;
  readonly stable: boolean;
  readonly contentAnchor: ContentAnchor;
}

interface Candidate {
  readonly element: Element;
  readonly rect: Rect;
  readonly box: AreaBox;
  /** Ancestors between the Reference element (excluded) and the element (excluded). */
  readonly ancestors: ReadonlySet<Element>;
  readonly order: number;
  readonly score: number;
}

function intersects(r: Rect, b: MarkupBox): boolean {
  return (
    r.left < b.right && r.left + r.width > b.left && r.top < b.bottom && r.top + r.height > b.top
  );
}

function isFixedPosition(position: string): boolean {
  return position === "fixed" || position === "sticky";
}

/**
 * Selects up to 3 Content_Anchors for Markup on a broad Reference element (Req 19.1, 19.2):
 *
 * 1. Candidates are descendants of the Reference element up to depth 4, in document order, whose
 *    box intersects `bounds`, that are not Broad, and whose box lies within [-1, 2] in Reference
 *    fractions. Excluded elements and `fixed` or `sticky` subtrees (another layer) are skipped.
 * 2. Each candidate scores its painted cells from a summed-area table, plus one per Arrow
 *    endpoint inside it. Candidates scoring 0 or under 25% of the best score are dropped.
 * 3. The rest are ordered by a stable attribute first, then by score, then by document order.
 * 4. Candidates are taken in that order, skipping any ancestor or descendant of one already
 *    taken and any whose Anchor fails to generate or parse, until 3 are taken.
 *
 * Each Anchor is generated at the element's center, and each `box` is the element's box in
 * Reference fractions. Call only when `isBroad(reference)`.
 */
export function selectContentAnchors(
  input: ContentAnchorInput,
  env: ContentAnchorEnv = {},
): ContentAnchorPick[] {
  const rectOf = env.rectOf ?? domRectOf;
  const childrenOf = env.childrenOf ?? domChildrenOf;
  const positionOf = env.positionOf ?? domPositionOf;
  const isExcluded = env.isExcluded ?? (() => false);
  const stableOf =
    env.stableOf ??
    ((el: Element) => Object.keys(computeStableAttributes(el, { isExcluded })).length > 0);
  const anchorOf =
    env.anchorOf ??
    ((el: Element, x: number, y: number) => generateAnchor(el, x, y, { isExcluded }));
  const docArea = documentArea(input.reference, env.documentSizeOf ?? domDocumentSizeOf);
  const refRect = rectOf(input.reference);
  const table = input.raster === null ? null : summedAreaTable(input.raster);

  const candidates: Candidate[] = [];
  const visit = (el: Element, depth: number, ancestors: ReadonlySet<Element>): void => {
    if (depth > MAX_CANDIDATE_DEPTH) return;
    for (const child of childrenOf(el)) {
      if (isExcluded(child) || isFixedPosition(positionOf(child))) continue;
      const rect = rectOf(child);
      const box = contentBox(rect, refRect);
      if (
        box !== null &&
        rect.width > 0 &&
        rect.height > 0 &&
        intersects(rect, input.bounds) &&
        !isBroadWith(child, rectOf, docArea)
      ) {
        const score = contentScore(table, input.arrows, rect);
        if (score > 0)
          candidates.push({
            element: child,
            rect,
            box,
            ancestors,
            order: candidates.length,
            score,
          });
      }
      const next = new Set(ancestors);
      next.add(child);
      visit(child, depth + 1, next);
    }
  };
  visit(input.reference, 1, new Set());

  const best = candidates.reduce((max, c) => Math.max(max, c.score), 0);
  const ranked = candidates
    .filter((c) => c.score >= MIN_SCORE_SHARE * best)
    .map((c) => ({ ...c, stable: stableOf(c.element) }))
    .sort((a, b) => Number(b.stable) - Number(a.stable) || b.score - a.score || a.order - b.order);

  const picks: (ContentAnchorPick & { readonly ancestors: ReadonlySet<Element> })[] = [];
  for (const c of ranked) {
    if (picks.length >= MAX_CONTENT_ANCHORS) break;
    const related = picks.some((p) => p.ancestors.has(c.element) || c.ancestors.has(p.element));
    if (related) continue;
    const generated = anchorOf(
      c.element,
      c.rect.left + c.rect.width / 2,
      c.rect.top + c.rect.height / 2,
    );
    if (!generated.ok) continue;
    const checked = parseAnchorValue(generated.value);
    if (!checked.ok) continue;
    picks.push({
      element: c.element,
      score: c.score,
      stable: c.stable,
      contentAnchor: { anchor: checked.value, box: c.box },
      ancestors: c.ancestors,
    });
  }
  return picks.map(({ element, score, stable, contentAnchor }) => ({
    element,
    score,
    stable,
    contentAnchor,
  }));
}
