// AreaBuilder: turns the MarkupDraft into a Reference_Anchor and an Area on Done (design
// "AreaBuilder", Req 3.1, 3.2, 3.6, 4.1 to 4.4, 15.7, 15.8, 18.2, 18.3, 19.1 to 19.3, gap 4).
//
// `build` runs the eight steps of the design:
//
// 1. Empty check: no Stroke, Arrow or base shape gives `empty`.
// 2. Layer check: Strokes and Arrows over more than one layer give `mixed_layers`.
// 3. Viewport geometry: every Stroke, Arrow and base shape in viewport px with the current host
//    boxes, and the bounding box `B` (brush radius, none for a lasso, and Arrow endpoint margin included).
// 4. Reference element: `chooseReference`, skipping the Pinpoint_UI_Root.
// 5. Area shape: `computeArea` (or `computeAreaSliced` with a scheduler); `too_complex` on refusal.
// 6. Reference_Anchor: the Anchor_Generator at the center of `B`; `anchor_failed` on error.
// 7. Content_Anchors when the Reference element is Broad, reported as `broad: true`.
// 8. Self-check with `parseAreaValue`; a failure is a bug, reported as `too_complex`.
//
// The DOM is read through injected functions with DOM defaults, so tests can supply boxes.
import { parseAreaValue, type Anchor, type AreaV1, type Result } from "@pinpoint/shared";
import { generateAnchor, type IsExcluded, type Rect } from "../anchor-generator";
import type { DraftSnapshot, LayerKey } from "../paint/markup-draft";
import {
  computeArea,
  computeAreaSliced,
  markupBounds,
  type AreaArrowInput,
  type AreaRaster,
  type AreaStrokeInput,
  type ComputeAreaInput,
  type SliceScheduler,
} from "./compute-area";
import {
  isBroad,
  selectContentAnchors,
  type ChildrenOf,
  type DocumentSizeOf,
} from "./content-anchors";
import {
  checkLayers,
  chooseReference,
  domParentOf,
  domPositionOf,
  domRectOf,
  layerOf,
  type MarkupBox,
  type ParentOf,
  type PositionOf,
} from "./reference";

export type BuildFailureReason = "empty" | "mixed_layers" | "too_complex" | "anchor_failed";

export interface BuiltArea {
  /** The Reference_Anchor, with `relativeX` and `relativeY` at the center of `rect` (Req 4.3). */
  readonly anchor: Anchor;
  /** The validated Area, including Content_Anchors when `broad` (Req 19.1). */
  readonly area: AreaV1;
  /** The Markup bounding box in viewport px, for placing the Composer beside it (Req 3.1). */
  readonly rect: Rect;
  /** The Reference element the Anchor and Area are relative to. */
  readonly reference: Element;
  /** True when the Reference element is a Broad_Anchor, so the Req 19.3 notice is shown. */
  readonly broad: boolean;
}

export type BuildResult =
  ({ readonly ok: true } & BuiltArea) | { readonly ok: false; readonly reason: BuildFailureReason };

export interface AreaBuilderEnv {
  /** Viewport box of an element. Default: `getBoundingClientRect`. */
  readonly rectOf?: (el: Element) => Rect;
  readonly parentOf?: ParentOf;
  readonly positionOf?: PositionOf;
  readonly childrenOf?: ChildrenOf;
  readonly documentSizeOf?: DocumentSizeOf;
  /** Elements never chosen or matched, such as anything inside the Pinpoint_UI_Root (Req 4.1). */
  readonly isExcluded?: IsExcluded;
  /** The Anchor of `el` for a point in viewport px. Default: the Anchor_Generator (Req 4.2). */
  readonly anchorOf?: (el: Element, x: number, y: number) => Result<Anchor, unknown>;
  /** Whether the Anchor_Generator would set a `stableAttributes` entry, for Content_Anchors. */
  readonly stableOf?: (el: Element) => boolean;
  /** When given, the shape is computed in time slices (Req 12.1). Default: synchronously. */
  readonly scheduler?: SliceScheduler;
}

const fail = (reason: BuildFailureReason): BuildResult => ({ ok: false, reason });

/** The draft in viewport px and the hosts it was drawn on. */
interface ViewportMarkup {
  readonly input: ComputeAreaInput;
  readonly hosts: readonly Element[];
}

/** Step 3: every Stroke, Arrow and base shape in viewport px with the current host boxes. */
function toViewport(draft: DraftSnapshot, rectOf: (el: Element) => Rect): ViewportMarkup {
  const boxes = new Map<Element, Rect>();
  const box = (host: Element): Rect => {
    let r = boxes.get(host);
    if (r === undefined) {
      r = rectOf(host);
      boxes.set(host, r);
    }
    return r;
  };
  const strokes: AreaStrokeInput[] = [];
  const rects: Rect[] = [];
  for (const stroke of draft.strokes) {
    const r = box(stroke.host);
    const p = stroke.points;
    if (stroke.shape === "rect") {
      if (p.length < 4) continue;
      const x0 = r.left + p[0]!;
      const y0 = r.top + p[1]!;
      const x1 = r.left + p[2]!;
      const y1 = r.top + p[3]!;
      rects.push({
        left: Math.min(x0, x1),
        top: Math.min(y0, y1),
        width: Math.abs(x1 - x0),
        height: Math.abs(y1 - y0),
      });
      continue;
    }
    strokes.push({
      points: p.map((v, k) => v + (k % 2 === 0 ? r.left : r.top)),
      // A lasso carries brush 0 and is filled as a closed polygon; a legacy path stamps capsules.
      brush: stroke.brush,
      shape: stroke.shape,
    });
  }
  const arrows: AreaArrowInput[] = draft.arrows.map((a) => {
    const r = box(a.host);
    return { sx: r.left + a.sx, sy: r.top + a.sy, ex: r.left + a.ex, ey: r.top + a.ey };
  });
  const base = draft.base;
  let basePolygons: number[][] = [];
  if (base !== null) {
    const r = box(base.host);
    basePolygons = base.polygons.map((poly) =>
      poly.map((v, k) => v + (k % 2 === 0 ? r.left : r.top)),
    );
  }
  const hosts = [
    ...(base === null ? [] : [base.host]),
    ...draft.strokes.map((s) => s.host),
    ...draft.arrows.map((a) => a.host),
  ];
  return {
    input: { strokes, arrows, basePolygons, rects },
    hosts: [...new Set(hosts)],
  };
}

function boxRect(b: MarkupBox): Rect {
  return { left: b.left, top: b.top, width: b.right - b.left, height: b.bottom - b.top };
}

function shiftBox(b: MarkupBox, dx: number, dy: number): MarkupBox {
  return { left: b.left + dx, top: b.top + dy, right: b.right + dx, bottom: b.bottom + dy };
}

/**
 * Builds the Reference_Anchor and Area for `draft` (design "AreaBuilder"). Never throws for
 * Markup it cannot use: each refusal is a `reason` the ToolController shows a message for, and
 * the draft is left unchanged.
 */
export async function build(draft: DraftSnapshot, env: AreaBuilderEnv = {}): Promise<BuildResult> {
  const rectOf = env.rectOf ?? domRectOf;
  const parentOf = env.parentOf ?? domParentOf;
  const positionOf = env.positionOf ?? domPositionOf;
  const isExcluded = env.isExcluded ?? (() => false);
  const anchorOf =
    env.anchorOf ??
    ((el: Element, x: number, y: number) => generateAnchor(el, x, y, { isExcluded }));

  // 1. Empty check (Req 3.2).
  if (draft.strokes.length === 0 && draft.arrows.length === 0 && draft.base === null) {
    return fail("empty");
  }

  // 2. Layer check (Req 18.2, 18.3). A base shape alone carries no layer key, so its host's
  // layer is used, as for any draft whose items carry none.
  const layers = checkLayers([...draft.strokes, ...draft.arrows]);
  if (!layers.ok) return fail("mixed_layers");

  // 3. Viewport geometry and the bounding box B.
  const { input, hosts } = toViewport(draft, rectOf);
  const bounds = markupBounds(input);
  if (bounds === null || hosts.length === 0) return fail("empty");
  const layer: LayerKey = layers.layer ?? layerOf(hosts[0]!, { positionOf, parentOf });

  // 4. Reference element (Req 4.1, 18.2, 18.6).
  const choice = chooseReference(hosts, bounds, layer, { rectOf, parentOf, isExcluded });
  if (choice === null) return fail("anchor_failed");
  const reference = choice.element;
  const refRect = rectOf(reference);

  // 5. Area shape (Req 5.5, 15.7, 15.8, gap 4).
  const computed =
    env.scheduler === undefined
      ? computeArea(input, refRect)
      : await computeAreaSliced(input, refRect, env.scheduler);
  if (!computed.ok) return fail(computed.error.reason === "empty" ? "empty" : "too_complex");

  // The page may have scrolled during a sliced computation. The Area is in fractions of the
  // Reference box and does not change; the px values read from here on follow the box.
  const now = env.scheduler === undefined ? refRect : rectOf(reference);
  const dx = now.left - refRect.left;
  const dy = now.top - refRect.top;
  const markupBox = shiftBox(choice.bounds, dx, dy);
  const traced = computed.value.raster;
  const raster: AreaRaster | null =
    traced === null ? null : { ...traced, left: traced.left + dx, top: traced.top + dy };
  const arrows = input.arrows.map((a) => ({
    sx: a.sx + dx,
    sy: a.sy + dy,
    ex: a.ex + dx,
    ey: a.ey + dy,
  }));

  // 6. Reference_Anchor at the center of B (Req 3.6, 4.2, 4.3).
  const rect = boxRect(markupBox);
  const generated = anchorOf(reference, rect.left + rect.width / 2, rect.top + rect.height / 2);
  if (!generated.ok) return fail("anchor_failed");

  // 7. Content_Anchors for a Broad_Anchor (Req 19.1 to 19.3).
  let area: AreaV1 = computed.value.area;
  const broad = isBroad(reference, { rectOf, documentSizeOf: env.documentSizeOf });
  if (broad) {
    const picks = selectContentAnchors(
      { reference, bounds: markupBox, raster, arrows },
      {
        rectOf,
        childrenOf: env.childrenOf,
        documentSizeOf: env.documentSizeOf,
        positionOf,
        isExcluded,
        stableOf: env.stableOf,
        anchorOf,
      },
    );
    if (picks.length > 0) area = { ...area, contentAnchors: picks.map((p) => p.contentAnchor) };
  }

  // 8. Self-check: a failure here is a bug, refused rather than stored.
  const checked = parseAreaValue(area);
  if (!checked.ok) return fail("too_complex");

  return { ok: true, anchor: generated.value, area: checked.value, rect, reference, broad };
}
