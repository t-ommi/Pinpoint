// Reference element choice and the layer check (design "AreaBuilder" steps 2 and 4,
// "Layer sampling"; Req 4.1, 4.4, 18.1, 18.2, 18.3, 18.6).
//
// Every function reads the tree, boxes and computed `position` values through injected
// functions, so property tests can run on synthetic trees and boxes. The defaults read the DOM.
import type { Rect } from "../anchor-generator";
import { FLOW, type LayerKey } from "../paint/markup-draft";

/** Containment tolerance for the Reference element walk, in px. */
export const CONTAIN_TOLERANCE_PX = 0.5;

/** The parent used for walking up, or null at the top of the tree. */
export type ParentOf = (el: Element) => Element | null;
/** The computed CSS `position` of an element. */
export type PositionOf = (el: Element) => string;
export type ReferenceRectOf = (el: Element) => Rect;

/** A Markup bounding box in viewport px, the shape `markupBounds` returns. */
export interface MarkupBox {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export const domParentOf: ParentOf = (el) => el.parentElement;

export const domPositionOf: PositionOf = (el) => {
  const view = el.ownerDocument.defaultView;
  return view === null ? "static" : view.getComputedStyle(el).position;
};

export const domRectOf: ReferenceRectOf = (el) => el.getBoundingClientRect();

export interface FixedContainerOptions {
  readonly positionOf?: PositionOf;
  readonly parentOf?: ParentOf;
  /**
   * Results of earlier walks. Every element visited by a walk is stored with the walk's
   * result, so a later lookup of any of them reads no computed style. The PaintSurface keeps
   * one per Stroke.
   */
  readonly cache?: WeakMap<Element, Element | null>;
}

function isFixedPosition(position: string): boolean {
  return position === "fixed" || position === "sticky";
}

/**
 * The Fixed_Container of `el`: `el` itself or its nearest ancestor whose computed `position` is
 * `fixed` or `sticky`, or null when `el` is in the page flow (glossary, Req 18.1).
 */
export function fixedContainerOf(el: Element, options: FixedContainerOptions = {}): Element | null {
  const positionOf = options.positionOf ?? domPositionOf;
  const parentOf = options.parentOf ?? domParentOf;
  const cache = options.cache;
  const visited: Element[] = [];
  let found: Element | null = null;
  for (let node: Element | null = el; node !== null; node = parentOf(node)) {
    const cached = cache?.get(node);
    if (cached !== undefined) {
      found = cached;
      break;
    }
    visited.push(node);
    if (isFixedPosition(positionOf(node))) {
      found = node;
      break;
    }
  }
  if (cache !== undefined) for (const node of visited) cache.set(node, found);
  return found;
}

/** The layer key of `el`: its Fixed_Container, or `FLOW` in the page flow. */
export function layerOf(el: Element, options: FixedContainerOptions = {}): LayerKey {
  return fixedContainerOf(el, options) ?? FLOW;
}

export type LayerCheck =
  /** `layer` is null when no item carries a layer key, for example a base shape alone. */
  | { readonly ok: true; readonly layer: LayerKey | null }
  | { readonly ok: false; readonly reason: "mixed_layers"; readonly layers: readonly LayerKey[] };

/**
 * The single-layer check (Req 18.2, 18.3). Takes the union of the layer sets of the Strokes and
 * Arrows of one Markup and accepts it only when the union has at most one key. Each Group_Item
 * is checked on its own (Req 18.8).
 */
export function checkLayers(
  items: Iterable<{ readonly layers: ReadonlySet<LayerKey> }>,
): LayerCheck {
  const union = new Set<LayerKey>();
  for (const item of items) for (const key of item.layers) union.add(key);
  if (union.size > 1) return { ok: false, reason: "mixed_layers", layers: [...union] };
  const [layer] = union;
  return { ok: true, layer: layer ?? null };
}

export interface ReferenceEnv {
  readonly rectOf?: ReferenceRectOf;
  readonly parentOf?: ParentOf;
  /** Elements that are never chosen, such as anything inside the Pinpoint_UI_Root (Req 4.1). */
  readonly isExcluded?: (el: Element) => boolean;
}

export interface ReferenceChoice {
  readonly element: Element;
  /**
   * The Markup box to compute the Area with: `bounds` as given, or intersected with the
   * Fixed_Container box when the walk stopped at a container that does not contain it, so the
   * Area never covers page flow content around the container (Req 18.6).
   */
  readonly bounds: MarkupBox;
  /** True when the element's box contains `bounds` as given, within 0.5 px. */
  readonly contains: boolean;
}

/** True when `rect` contains `box` within `CONTAIN_TOLERANCE_PX` on every side. */
export function rectContains(rect: Rect, box: MarkupBox): boolean {
  const t = CONTAIN_TOLERANCE_PX;
  return (
    rect.left <= box.left + t &&
    rect.top <= box.top + t &&
    rect.left + rect.width >= box.right - t &&
    rect.top + rect.height >= box.bottom - t
  );
}

/**
 * Clamps every side of `box` into `rect`. That is the intersection when they overlap; disjoint
 * boxes give a zero-size box on the nearest edge of `rect`.
 */
function intersect(box: MarkupBox, rect: Rect): MarkupBox {
  const x = (v: number): number => Math.min(rect.left + rect.width, Math.max(rect.left, v));
  const y = (v: number): number => Math.min(rect.top + rect.height, Math.max(rect.top, v));
  return { left: x(box.left), top: y(box.top), right: x(box.right), bottom: y(box.bottom) };
}

function ancestorsOf(el: Element, parentOf: ParentOf): Element[] {
  const out: Element[] = [];
  for (let node: Element | null = el; node !== null; node = parentOf(node)) out.push(node);
  return out;
}

/**
 * The lowest common ancestor of `hosts` (an element counts as its own ancestor), or null when
 * `hosts` is empty or the hosts share no ancestor.
 */
export function lowestCommonAncestor(
  hosts: Iterable<Element>,
  parentOf: ParentOf = domParentOf,
): Element | null {
  let chain: Element[] | null = null;
  for (const host of hosts) {
    if (chain === null) {
      chain = ancestorsOf(host, parentOf);
      continue;
    }
    const mine = new Set(ancestorsOf(host, parentOf));
    const at = chain.findIndex((node) => mine.has(node));
    if (at === -1) return null;
    chain = chain.slice(at);
  }
  return chain?.[0] ?? null;
}

function isBody(el: Element): boolean {
  return el === el.ownerDocument.body;
}

/**
 * Chooses the Reference element for Markup with bounding box `bounds` drawn on `hosts` in
 * `layer` (Req 4.1, 18.2). Starts at the lowest common ancestor of the hosts and walks up until
 * an element's box contains `bounds` within 0.5 px, so the result is the deepest containing
 * element on that chain. Excluded elements are never chosen.
 *
 * - In a Fixed_Container layer, the walk stops at the container, and `bounds` is intersected
 *   with its box when the container does not contain it. The result is always the container or
 *   one of its descendants, never page flow content under it (Req 18.2, 18.6).
 * - In the page flow, the walk stops at `body`, or at the top of the tree (`documentElement`).
 *
 * Returns null when no host is usable or the hosts share no ancestor.
 */
export function chooseReference(
  hosts: Iterable<Element>,
  bounds: MarkupBox,
  layer: LayerKey,
  env: ReferenceEnv = {},
): ReferenceChoice | null {
  const rectOf = env.rectOf ?? domRectOf;
  const parentOf = env.parentOf ?? domParentOf;
  const isExcluded = env.isExcluded ?? (() => false);
  const usable = [...hosts].filter((host) => !isExcluded(host));
  const lca = lowestCommonAncestor(usable, parentOf);
  if (lca === null) return null;

  const container = layer === FLOW ? null : layer;
  if (container !== null && !ancestorsOf(lca, parentOf).includes(container)) {
    // The hosts lie outside the container that the samples report. Stay in the layer.
    return stopAtContainer(container, bounds, rectOf);
  }

  let last: Element | null = null;
  for (let node: Element | null = lca; node !== null; node = parentOf(node)) {
    if (isExcluded(node)) continue;
    if (rectContains(rectOf(node), bounds)) return { element: node, bounds, contains: true };
    if (node === container) return stopAtContainer(node, bounds, rectOf);
    if (container === null && isBody(node)) return { element: node, bounds, contains: false };
    last = node;
  }
  return last === null ? null : { element: last, bounds, contains: false };
}

function stopAtContainer(
  container: Element,
  bounds: MarkupBox,
  rectOf: ReferenceRectOf,
): ReferenceChoice {
  const rect = rectOf(container);
  if (rectContains(rect, bounds)) return { element: container, bounds, contains: true };
  return { element: container, bounds: intersect(bounds, rect), contains: false };
}
