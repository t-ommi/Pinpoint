// AreaHighlightRenderer: draws every stored Area as an Area_Highlight (annotation-tools design
// "AreaHighlightRenderer"; Req 7.1, 7.3, 7.4, 7.6, 7.7, 7.8, 8.3, 13.4, 18.5, 18.6).
//
// One `<svg>` layer, fixed to the viewport inside the closed shadow root and placed before the
// overlay, so the Highlighter, the PaintLayer, Pins and every other Pinpoint UI draw above it
// (Req 7.8). The layer and everything in it have `pointer-events: none` (Req 7.6). Each located
// Group_Item with an Area gets one `<g>`:
//
// - a halo `<path>` (4 px light stroke) under the shape `<path>` (`fill-rule="evenodd"`, accent
//   fill, 2 px accent outline), so 1 px of light halo shows outside the outline (Req 7.7);
// - one `<path>` with a polygon per Arrow: a 3 px shaft and a 14 px head like the PaintLayer
//   Arrows, filled with the accent and ringed by a light halo (Req 15.6).
//
// Frames follow the PositionLoop pattern: page scroll, viewport resize and size changes of the
// Reference, Content_Anchor and Fixed_Container elements share one animation frame. In it the
// renderer reads each box once and recomputes path data with `placeAreaOn` only for Areas whose
// boxes changed (Req 7.3). It hides Areas more than one viewport away, and Areas that lie outside
// their element's visible box (Req 8.3). An Area whose Reference element is inside a
// Fixed_Container is clipped to the container's live box (Req 18.5, 18.6).
//
// Emphasis: Areas are drawn at low emphasis (8% fill, dashed outline). Every Area of the Feedback
// whose Pin is hovered or focused (`setHovered`), or whose thread is open (`setActive`), is drawn
// at full emphasis (18% fill, solid outline) (Req 7.4, 16.9). Transitions are removed under
// `prefers-reduced-motion: reduce` (Req 13.4; see styles.ts).
//
// The renderer is the ToolController's `AreasPort`: "Hide areas" hides the layer and is
// persisted with `storage.set("pinpoint.hideAreas", "1")` (Req 7.7).
//
// Integration (task 9.5): call `render(areaHighlightEntries(store))` after each FeedbackStore
// change, pass the renderer as the ToolController's `areas` port, and forward Pin hover, focus
// and thread selection to `setHovered` and `setActive`. Pins read the Area placement through
// `placementOf`.
import type { AreaArrow, AreaPolygon, AreaV1 } from "@pinpoint/shared";
import type { Point, Rect } from "../anchor-generator";
import { domParentOf, domPositionOf, domRectOf, fixedContainerOf } from "../area/reference";
import type { ParentOf, PositionOf } from "../area/reference";
import type { FeedbackStore, FeedbackStoreGroupItem } from "../feedback-store";
import type { Storage } from "../hosts";
import { ARROW_HEAD_PX, ARROW_LINE_PX, arrowHead } from "../paint/paint-layer";
import { createPositionLoop, type PositionLoop } from "../position-loop";
import {
  AREA_ARROWS_CLASS,
  AREA_EMPHASIS_CLASS,
  AREA_HALO_CLASS,
  AREA_HIGHLIGHT_CLASS,
  AREA_LAYER_CLASS,
  AREA_SHAPE_CLASS,
} from "../styles";
import type { AreasPort } from "../tools/tool-controller";
import type { UiRoot } from "../ui-root";
import { placeAreaOn, type Placement, type PlaceAreaOnEnv } from "./markup-resolver";

/** Storage key of the "Hide areas" setting; the value is "1" while Areas are hidden (Req 7.7). */
export const HIDE_AREAS_KEY = "pinpoint.hideAreas";

const SVG_NS = "http://www.w3.org/2000/svg";

/** One Group_Item as the renderer reads it. `FeedbackStoreGroupItem<Element>` satisfies it. */
export type AreaHighlightItem = Pick<
  FeedbackStoreGroupItem<Element>,
  "index" | "area" | "target" | "contentTargets"
>;

/** The Group_Items of one Feedback, Primary_Item first. */
export interface AreaHighlightEntry {
  readonly id: string;
  readonly items: readonly AreaHighlightItem[];
}

/**
 * The renderer input for every Feedback in the store, in Pin number order. Items without an Area
 * or without a resolved Reference element draw nothing, so they are left in and skipped later.
 */
export function areaHighlightEntries(
  store: Pick<FeedbackStore<Element>, "items" | "itemsFor">,
): AreaHighlightEntry[] {
  return store.items().map(({ feedback }) => ({
    id: feedback.id,
    items: store.itemsFor(feedback.id) ?? [],
  }));
}

export type ViewportSize = { readonly width: number; readonly height: number };

/** Environment for layout reads. The defaults read the DOM; tests inject them where jsdom has no layout. */
export interface AreaHighlightEnv extends PlaceAreaOnEnv {
  readonly positionOf?: PositionOf;
  readonly viewport?: () => ViewportSize;
}

export interface AreaHighlightRendererOptions {
  ui: UiRoot;
  /** Persists "Hide areas" (Req 7.7). Without it the setting lasts for this page load only. */
  storage?: Pick<Storage, "get" | "set" | "remove">;
  env?: AreaHighlightEnv;
}

export interface AreaHighlightRenderer extends AreasPort {
  /** The `<svg>` layer. */
  readonly element: SVGSVGElement;
  /** Syncs the drawn Areas with `entries`: adds, updates in place and removes groups. */
  render(entries: readonly AreaHighlightEntry[]): void;
  /** Re-measures every Area in the next animation frame. */
  refresh(): void;
  /** The Feedback whose thread is open, drawn at full emphasis (Req 7.4, 9.2, 16.9). */
  setActive(feedbackId: string | null): void;
  readonly activeId: string | null;
  /** The Feedback whose Pin is hovered or focused, drawn at full emphasis (Req 7.4, 16.9). */
  setHovered(feedbackId: string | null): void;
  readonly hoveredId: string | null;
  /**
   * The current placement of one Group_Item's Area, for its Pin (Req 7.2): null when the Area lies
   * outside its element's visible box or the element is gone, so the Pin goes to the element
   * (Req 8.3); undefined when the item is not drawn here (element item, unlocated, unknown id).
   * Reuses the last frame's placement while the boxes are unchanged.
   */
  placementOf(feedbackId: string, itemIndex: number): Placement | undefined;
  /** Removes the layer, every listener and observer. Idempotent. */
  destroy(): void;
}

/**
 * The outline of an Arrow from `(x1, y1)` to `(x2, y2)` in px: a shaft `line` px wide joined to
 * the PaintLayer arrowhead, as 7 points (shaft start, shaft end, head corner, tip, head corner,
 * shaft end, shaft start). Null for a zero-length Arrow.
 */
export function arrowPolygon(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  line = ARROW_LINE_PX,
  head = ARROW_HEAD_PX,
): Point[] | null {
  const h = arrowHead(x1, y1, x2, y2, head);
  if (h === null) return null;
  const length = Math.hypot(x2 - x1, y2 - y1);
  // Unit normal on the side of `h.left`.
  const nx = (-(y2 - y1) / length) * (line / 2);
  const ny = ((x2 - x1) / length) * (line / 2);
  const [bx, by] = h.base;
  return [
    { x: x1 + nx, y: y1 + ny },
    { x: bx + nx, y: by + ny },
    { x: h.left[0], y: h.left[1] },
    { x: h.tip[0], y: h.tip[1] },
    { x: h.right[0], y: h.right[1] },
    { x: bx - nx, y: by - ny },
    { x: x1 - nx, y: y1 - ny },
  ];
}

/** Rounds to 0.01 px, which keeps path strings short without visible error. */
function n(value: number): string {
  return String(Math.round(value * 100) / 100);
}

function pathOf(points: readonly Point[]): string {
  return points.map((p, i) => `${i === 0 ? "M" : "L"}${n(p.x)} ${n(p.y)}`).join(" ") + " Z";
}

/** Path data of the polygons of `shape` in px, one closed subpath each, for `fill-rule="evenodd"`. */
export function shapePath(
  shape: readonly AreaPolygon[],
  toPx: (x: number, y: number) => Point,
): string {
  const parts: string[] = [];
  for (const polygon of shape) {
    if (polygon.length < 6) continue;
    const points: Point[] = [];
    for (let i = 0; i + 1 < polygon.length; i += 2) points.push(toPx(polygon[i]!, polygon[i + 1]!));
    parts.push(pathOf(points));
  }
  return parts.join(" ");
}

/** Path data of every Arrow polygon in px. */
export function arrowsPath(
  arrows: readonly AreaArrow[],
  toPx: (x: number, y: number) => Point,
): string {
  const parts: string[] = [];
  for (const [x1, y1, x2, y2] of arrows) {
    const a = toPx(x1, y1);
    const b = toPx(x2, y2);
    const polygon = arrowPolygon(a.x, a.y, b.x, b.y);
    if (polygon !== null) parts.push(pathOf(polygon));
  }
  return parts.join(" ");
}

interface Highlight {
  readonly id: string;
  readonly index: number;
  area: AreaV1;
  target: Element;
  contentTargets: readonly (Element | null)[];
  /** The Fixed_Container of `target`, read when the target changes (Req 18.5). */
  container: Element | null;
  readonly g: SVGGElement;
  readonly halo: SVGPathElement;
  readonly shape: SVGPathElement;
  readonly arrows: SVGPathElement;
  readonly clipId: string;
  clip: SVGClipPathElement | null;
  clipRect: SVGRectElement | null;
  /** The boxes the last placement was computed from, or null to force a new one. */
  key: string | null;
  placement: Placement;
}

let nextClipId = 0;

function sameTargets(a: readonly (Element | null)[], b: readonly (Element | null)[]): boolean {
  return a.length === b.length && a.every((t, i) => t === b[i]);
}

function rectKey(r: Rect | null): string {
  return r === null ? "-" : `${r.left},${r.top},${r.width},${r.height}`;
}

function svg<K extends keyof SVGElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
): SVGElementTagNameMap[K] {
  const node = doc.createElementNS(SVG_NS, tag);
  if (className !== undefined) node.setAttribute("class", className);
  return node;
}

function setHiddenAttr(node: Element, hidden: boolean): void {
  if (hidden) node.setAttribute("hidden", "");
  else node.removeAttribute("hidden");
}

export function createAreaHighlightRenderer(
  options: AreaHighlightRendererOptions,
): AreaHighlightRenderer {
  const { ui, storage } = options;
  const env = options.env ?? {};
  const doc = ui.doc;
  const view = doc.defaultView;
  const rectOf = env.rectOf ?? domRectOf;
  const parentOf: ParentOf = env.parentOf ?? domParentOf;
  const positionOf = env.positionOf ?? domPositionOf;
  const connected = env.isConnected ?? ((node: Element) => node.isConnected);
  const viewport =
    env.viewport ??
    ((): ViewportSize => ({
      width: doc.documentElement.clientWidth || (view?.innerWidth ?? 0),
      height: doc.documentElement.clientHeight || (view?.innerHeight ?? 0),
    }));

  const element = svg(doc, "svg", AREA_LAYER_CLASS);
  element.setAttribute("aria-hidden", "true");
  element.setAttribute("focusable", "false");
  const defs = svg(doc, "defs");
  element.appendChild(defs);
  // Before the overlay: under the Highlighter, PaintLayer, Pins and every other Pinpoint UI.
  ui.overlay.before(element);

  const highlights = new Map<string, Highlight>();
  const observed = new Set<Element>();
  const loop: PositionLoop = createPositionLoop(view, measure);
  let hidden = readHidden();
  let activeId: string | null = null;
  let hoveredId: string | null = null;
  let destroyed = false;
  setHiddenAttr(element, hidden);

  function readHidden(): boolean {
    try {
      return storage?.get(HIDE_AREAS_KEY) === "1";
    } catch {
      return false;
    }
  }

  function writeHidden(value: boolean): void {
    try {
      if (value) storage?.set(HIDE_AREAS_KEY, "1");
      else storage?.remove(HIDE_AREAS_KEY);
    } catch {
      // The setting still applies to this page load.
    }
  }

  /** The boxes a placement depends on, read through `box` (one read per element per frame). */
  function keyOf(h: Highlight, box: (node: Element) => Rect, vp: ViewportSize): string {
    const parts = [rectKey(box(h.target))];
    (h.area.contentAnchors ?? []).forEach((_, i) => {
      const t = h.contentTargets[i] ?? null;
      parts.push(rectKey(t !== null && connected(t) ? box(t) : null));
    });
    const c = h.container;
    parts.push(rectKey(c !== null && connected(c) ? box(c) : null));
    parts.push(`${vp.width}x${vp.height}`);
    return parts.join("|");
  }

  function place(h: Highlight, box: (node: Element) => Rect): Placement {
    return placeAreaOn(h.area, h.target, h.contentTargets, { ...env, rectOf: box });
  }

  function hide(h: Highlight): void {
    setHiddenAttr(h.g, true);
  }

  /** True when `r` lies more than one viewport away from the viewport on any side. */
  function isFar(r: Rect, vp: ViewportSize): boolean {
    return (
      r.left + r.width < -vp.width ||
      r.left > 2 * vp.width ||
      r.top + r.height < -vp.height ||
      r.top > 2 * vp.height
    );
  }

  function clipTo(h: Highlight, r: Rect | null): void {
    if (r === null) {
      if (h.clip !== null) {
        h.clip.remove();
        h.clip = null;
        h.clipRect = null;
        h.g.removeAttribute("clip-path");
      }
      return;
    }
    if (h.clip === null || h.clipRect === null) {
      h.clip = svg(doc, "clipPath");
      h.clip.setAttribute("id", h.clipId);
      h.clip.setAttribute("clipPathUnits", "userSpaceOnUse");
      h.clipRect = svg(doc, "rect");
      h.clip.appendChild(h.clipRect);
      defs.appendChild(h.clip);
      h.g.setAttribute("clip-path", `url(#${h.clipId})`);
    }
    h.clipRect.setAttribute("x", n(r.left));
    h.clipRect.setAttribute("y", n(r.top));
    h.clipRect.setAttribute("width", n(Math.max(0, r.width)));
    h.clipRect.setAttribute("height", n(Math.max(0, r.height)));
  }

  /** The PositionLoop measure callback: one pass over every Area in this frame. */
  function measure(): void {
    if (destroyed || hidden) return;
    const vp = viewport();
    const boxes = new Map<Element, Rect>();
    const box = (node: Element): Rect => {
      let r = boxes.get(node);
      if (r === undefined) {
        r = rectOf(node);
        boxes.set(node, r);
      }
      return r;
    };
    for (const h of highlights.values()) {
      if (!connected(h.target)) {
        h.key = null;
        h.placement = null;
        hide(h);
        continue;
      }
      const key = keyOf(h, box, vp);
      if (key === h.key) continue;
      h.key = key;
      h.placement = place(h, box);
      const p = h.placement;
      // Outside the element's visible box: the Pin goes to the element, no highlight (Req 8.3).
      if (p === null || isFar(p.box, vp)) {
        hide(h);
        continue;
      }
      const d = shapePath(h.area.shape, p.toPx);
      h.halo.setAttribute("d", d);
      h.shape.setAttribute("d", d);
      h.arrows.setAttribute("d", arrowsPath(h.area.arrows, p.toPx));
      const c = h.container;
      clipTo(h, c !== null && connected(c) ? box(c) : null);
      setHiddenAttr(h.g, false);
    }
  }

  function containerOf(target: Element): Element | null {
    return fixedContainerOf(target, { positionOf, parentOf });
  }

  function emphasize(h: Highlight): void {
    const full = h.id === activeId || h.id === hoveredId;
    h.g.classList.toggle(AREA_EMPHASIS_CLASS, full);
  }

  function create(id: string, item: AreaHighlightItem, area: AreaV1, target: Element): Highlight {
    const g = svg(doc, "g", AREA_HIGHLIGHT_CLASS);
    g.setAttribute("data-feedback-id", id);
    g.setAttribute("data-item", String(item.index));
    setHiddenAttr(g, true);
    const halo = svg(doc, "path", AREA_HALO_CLASS);
    const shape = svg(doc, "path", AREA_SHAPE_CLASS);
    shape.setAttribute("fill-rule", "evenodd");
    const arrows = svg(doc, "path", AREA_ARROWS_CLASS);
    g.append(halo, shape, arrows);
    element.appendChild(g);
    const h: Highlight = {
      id,
      index: item.index,
      area,
      target,
      contentTargets: [...item.contentTargets],
      container: containerOf(target),
      g,
      halo,
      shape,
      arrows,
      clipId: `pp-area-clip-${++nextClipId}`,
      clip: null,
      clipRect: null,
      key: null,
      placement: null,
    };
    emphasize(h);
    return h;
  }

  function remove(key: string, h: Highlight): void {
    h.g.remove();
    h.clip?.remove();
    highlights.delete(key);
  }

  /** Observes exactly the elements the drawn Areas depend on, and nothing while hidden. */
  function syncObserved(): void {
    const want = new Set<Element>();
    if (!hidden) {
      for (const h of highlights.values()) {
        want.add(h.target);
        for (const t of h.contentTargets) if (t !== null) want.add(t);
        if (h.container !== null) want.add(h.container);
      }
    }
    for (const node of [...observed]) {
      if (!want.has(node)) {
        observed.delete(node);
        loop.unobserve(node);
      }
    }
    for (const node of want) {
      if (!observed.has(node)) {
        observed.add(node);
        loop.observe(node);
      }
    }
  }

  const renderer: AreaHighlightRenderer = {
    element,

    get hidden() {
      return hidden;
    },

    setHidden(value) {
      if (destroyed || value === hidden) return;
      hidden = value;
      writeHidden(value);
      setHiddenAttr(element, value);
      if (!value) for (const h of highlights.values()) h.key = null;
      syncObserved();
      if (!value) loop.schedule();
    },

    render(entries) {
      if (destroyed) return;
      const seen = new Set<string>();
      let changed = false;
      for (const entry of entries) {
        for (const item of entry.items) {
          const { area, target } = item;
          if (area === null || target === null) continue;
          const key = `${entry.id}:${item.index}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const h = highlights.get(key);
          if (h === undefined) {
            highlights.set(key, create(entry.id, item, area, target));
            changed = true;
            continue;
          }
          if (h.target !== target) {
            h.target = target;
            h.container = containerOf(target);
          } else if (h.area === area && sameTargets(h.contentTargets, item.contentTargets)) {
            continue;
          }
          h.area = area;
          h.contentTargets = [...item.contentTargets];
          h.key = null;
          changed = true;
        }
      }
      for (const [key, h] of [...highlights]) {
        if (!seen.has(key)) {
          remove(key, h);
          changed = true;
        }
      }
      if (!changed) return;
      syncObserved();
      loop.schedule();
    },

    refresh() {
      if (!destroyed && !hidden && highlights.size > 0) loop.schedule();
    },

    setActive(feedbackId) {
      if (destroyed) return;
      activeId = feedbackId;
      for (const h of highlights.values()) emphasize(h);
    },

    get activeId() {
      return activeId;
    },

    setHovered(feedbackId) {
      if (destroyed) return;
      hoveredId = feedbackId;
      for (const h of highlights.values()) emphasize(h);
    },

    get hoveredId() {
      return hoveredId;
    },

    placementOf(feedbackId, itemIndex) {
      if (destroyed) return undefined;
      const h = highlights.get(`${feedbackId}:${itemIndex}`);
      if (h === undefined) return undefined;
      if (!connected(h.target)) return null;
      const boxes = new Map<Element, Rect>();
      const box = (node: Element): Rect => {
        let r = boxes.get(node);
        if (r === undefined) {
          r = rectOf(node);
          boxes.set(node, r);
        }
        return r;
      };
      if (h.key !== null && keyOf(h, box, viewport()) === h.key) return h.placement;
      return place(h, box);
    },

    destroy() {
      if (destroyed) return;
      destroyed = true;
      loop.destroy();
      observed.clear();
      highlights.clear();
      element.remove();
    },
  };
  return renderer;
}
