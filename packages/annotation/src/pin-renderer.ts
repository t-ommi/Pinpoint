// PinRenderer: one numbered `<button>` per located Feedback in a fixed layer inside the UiRoot
// (Req 18.1, 18.6, 18.10). The layer has `pointer-events: none` and only the Pins opt back in,
// so clicks elsewhere reach the host page. Geometry is read and written in the PositionLoop's
// animation frame (Req 18.3). Re-rendering updates existing buttons in place, so a Status change
// keeps the Pin number and position (Req 18.9).
//
// With the optional `markup` input (annotation-tools design "PinRenderer changes"), Pins are
// keyed by Feedback and Group_Item index, one per located Group_Item (Req 16.8, 16.10):
//
// - Area items sit at the placed top-left of `area.box`, clamped into the viewport with an 8 px
//   margin while any part of the box is visible, and hidden otherwise (Req 7.2, 15.8). The
//   placement comes from the AreaHighlightRenderer's `placementOf`, or from `placeAreaOn` when
//   no highlight exists. A null placement puts the Pin at its element (Req 8.3).
// - Group_Feedback Pins read `n.k` (Req 16.8). A Moved Area shows a "!" badge and its
//   `aria-label` ends with ", may have moved" (Req 19.5).
// - Hovering or focusing any Pin emphasizes every Pin and Area of that Feedback, and activating
//   one opens the thread and marks all of them active (Req 7.4, 7.5, 16.9).
//
// Without `markup` the renderer behaves exactly as in the mvp: one Pin per Feedback at its Anchor.
import type { Anchor, AreaV1, FeedbackDTO, Priority, Status } from "@pinpoint/shared";
import { domRectOf } from "./area/reference";
import { el } from "./dom";
import type { FeedbackStoreGroupItem, FeedbackStoreItem } from "./feedback-store";
import type { PanelHost } from "./hosts";
import { createPositionLoop } from "./position-loop";
import type { AreaHighlightRenderer, ViewportSize } from "./render/area-highlight";
import { placeAreaOn, type Placement, type PlaceAreaOnEnv } from "./render/markup-resolver";
import {
  INTERACTIVE_CLASS,
  OVERLAY_CLASS,
  PIN_CHECK_CLASS,
  PIN_ACTIVE_CLASS,
  PIN_CLASS,
  PIN_EMPHASIS_CLASS,
  PIN_LAYER_CLASS,
  PIN_MOVED_CLASS,
  PIN_RESOLVED_CLASS,
} from "./styles";
import type { UiRoot } from "./ui-root";

export type PinRect = Pick<DOMRectReadOnly, "left" | "top" | "width" | "height">;
export type PinPoint = { readonly x: number; readonly y: number };

/** The Pin center in viewport coordinates for an element rectangle and Anchor fractions. Pure. */
export function pinPosition(
  rect: PinRect,
  anchor: Pick<Anchor, "relativeX" | "relativeY">,
): PinPoint {
  return {
    x: rect.left + anchor.relativeX * rect.width,
    y: rect.top + anchor.relativeY * rect.height,
  };
}

/** Suffix of the `aria-label` of a Moved Area's Pin (annotation-tools Req 19.5). */
export const PIN_MOVED_SUFFIX = ", may have moved";

/**
 * `aria-label` of a Pin: number, title, Status and Priority (MVP Req 18.6, Req 6.9). `pin` is the
 * visible label, such as `3` or `3.2` for a Group_Item (annotation-tools Req 16.8); `moved` adds
 * ", may have moved" (Req 19.5).
 */
export function pinLabel(
  pin: number | string,
  title: string,
  status: Status,
  priority: Priority,
  moved = false,
): string {
  return `Pin ${pin}: ${title}, ${status}, Priority ${priority}${moved ? PIN_MOVED_SUFFIX : ""}`;
}

/** The check-mark glyph shown on Resolved Pins as a non-color indicator (Req 18.7). */
export const PIN_CHECK_GLYPH = "\u2713";

/** The badge glyph shown on the Pin of a Moved Area as a non-color indicator (Req 19.5). */
export const PIN_MOVED_GLYPH = "!";

/**
 * The visible label of one Group_Item's Pin (Req 16.8). Group_Feedback (two or more items) gets
 * `n.k` with k = `itemIndex + 1`; other Feedback gets the mvp label `n`. Pure: it depends on the
 * stored item position and count only, not on which items resolved.
 */
export function pinItemLabel(pinNumber: number, itemIndex: number, itemCount: number): string {
  return itemCount >= 2 ? `${pinNumber}.${itemIndex + 1}` : String(pinNumber);
}

/** Every Pin label of one Feedback with `itemCount` stored items, by item index. Pure. */
export function pinItemLabels(pinNumber: number, itemCount: number): string[] {
  const count = Math.max(1, Math.floor(itemCount));
  return Array.from({ length: count }, (_, i) => pinItemLabel(pinNumber, i, count));
}

/** One Feedback of a Page as the label rule reads it: its stored Pin number and item count. */
export type PinLabelInput = {
  readonly id: string;
  readonly pinNumber: number;
  readonly itemCount: number;
};

/**
 * The Pin labels of a whole Page, by Feedback id and item index (Req 16.8). Pin numbers are the
 * stored ones (Req 13.8), unchanged; a repeated id keeps its first entry. Pure.
 */
export function pagePinLabels(feedback: readonly PinLabelInput[]): Map<string, string[]> {
  const labels = new Map<string, string[]>();
  for (const f of feedback) {
    if (labels.has(f.id)) continue;
    labels.set(f.id, pinItemLabels(f.pinNumber, f.itemCount));
  }
  return labels;
}

/** Margin between an Area Pin clamped into the viewport and the viewport edge (Req 7.2, 15.8). */
export const AREA_PIN_MARGIN_PX = 8;

/**
 * Where an Area Pin goes for the placed `box` (Req 7.2, 15.8). Pure:
 *
 * - the box's top-left, when that point is inside the viewport (edges included);
 * - otherwise, when any part of the box is visible, the top-left clamped per axis into the
 *   viewport with a `margin` px inset;
 * - otherwise null: the Pin is hidden.
 */
export function areaPinPosition(
  box: PinRect,
  viewport: ViewportSize,
  margin = AREA_PIN_MARGIN_PX,
): PinPoint | null {
  const { width: vw, height: vh } = viewport;
  const x = box.left;
  const y = box.top;
  if (x >= 0 && x <= vw && y >= 0 && y <= vh) return { x, y };
  const visible = x <= vw && x + box.width >= 0 && y <= vh && y + box.height >= 0;
  if (!visible) return null;
  const clamp = (v: number, size: number) =>
    Math.min(Math.max(v, margin), Math.max(margin, size - margin));
  return { x: clamp(x, vw), y: clamp(y, vh) };
}

/** Where one Area item's Pin goes, and whether it shows the Moved_Indicator. */
export interface MarkupPinPosition {
  /** The Pin center, or null when the Pin is hidden. */
  readonly point: PinPoint | null;
  readonly moved: boolean;
}

/**
 * The Pin of an Area item (design "PinRenderer changes"). A placed Area uses `areaPinPosition` and
 * its `moved` flag (Req 7.2, 15.8, 19.5). A null placement, an Area outside its element or a gone
 * element, puts the Pin at the element as in the mvp (Req 8.3). Pure.
 */
export function markupPinPosition(
  placement: Placement,
  elementRect: PinRect,
  anchor: Pick<Anchor, "relativeX" | "relativeY">,
  viewport: ViewportSize,
): MarkupPinPosition {
  if (placement === null) return { point: pinPosition(elementRect, anchor), moved: false };
  return { point: areaPinPosition(placement.box, viewport), moved: placement.moved };
}

/** One Group_Item as the PinRenderer reads it. `FeedbackStoreGroupItem<Element>` satisfies it. */
export type PinMarkupItem = Pick<
  FeedbackStoreGroupItem<Element>,
  "index" | "anchor" | "area" | "target" | "contentTargets"
>;

/** Layout reads for Area Pins. The defaults read the DOM; tests inject them where jsdom has no layout. */
export interface PinRendererEnv extends PlaceAreaOnEnv {
  readonly viewport?: () => ViewportSize;
}

/** The annotation-tools inputs. Without them the renderer keeps the mvp behavior. */
export interface PinMarkupOptions {
  /** Per-item state of a Feedback: the FeedbackStore's `itemsFor` with the `markup` option. */
  itemsFor(id: string): readonly PinMarkupItem[] | null;
  /**
   * The AreaHighlightRenderer: Area placements for Pins, and emphasis of every Area of the
   * Feedback whose Pin is hovered, focused or activated (Req 7.4, 16.9).
   */
  areas?: Pick<AreaHighlightRenderer, "placementOf" | "setHovered" | "setActive">;
  env?: PinRendererEnv;
}

export interface PinRendererOptions {
  ui: UiRoot;
  panel: Pick<PanelHost, "openThread">;
  /** annotation-tools: one Pin per Group_Item, Area Pin placement, labels and emphasis. */
  markup?: PinMarkupOptions;
}

export interface PinRenderer {
  /** Syncs the Pins with the store items: adds, updates in place and removes buttons. */
  render(items: readonly FeedbackStoreItem<Element>[]): void;
  /** Re-measures every Pin in the next animation frame. */
  refresh(): void;
  /** Marks the Pins of `feedbackId` as active and every other Pin as not active (Req 25.4). */
  setActive(feedbackId: string | null): void;
  /** The id whose Pins are marked active, or null. */
  readonly activeId: string | null;
  /** Removes every Pin, listener and observer. Idempotent. */
  destroy(): void;
}

interface Pin {
  readonly key: string;
  readonly id: string;
  readonly index: number;
  readonly button: HTMLButtonElement;
  readonly number: HTMLSpanElement;
  check: HTMLSpanElement | null;
  badge: HTMLSpanElement | null;
  target: Element;
  anchor: Anchor;
  area: AreaV1 | null;
  contentTargets: readonly (Element | null)[];
  /** The elements this Pin watches for size changes. */
  watched: readonly Element[];
  feedback: FeedbackDTO;
  label: string;
  moved: boolean;
  /** Key of the last rendered content, so unchanged items do not touch the DOM. */
  content: string;
}

function contentKey(pin: Pin): string {
  return JSON.stringify([
    pin.label,
    pin.feedback.title,
    pin.feedback.status,
    pin.feedback.priority,
    pin.moved,
  ]);
}

function sameTargets(a: readonly (Element | null)[], b: readonly (Element | null)[]): boolean {
  return a.length === b.length && a.every((t, i) => t === b[i]);
}

function watchedOf(target: Element, contentTargets: readonly (Element | null)[]): Element[] {
  const nodes = [target];
  for (const t of contentTargets) if (t !== null && !nodes.includes(t)) nodes.push(t);
  return nodes;
}

/** The fields of one Pin to sync from the store. */
interface PinInput {
  readonly key: string;
  readonly id: string;
  readonly index: number;
  readonly target: Element;
  readonly anchor: Anchor;
  readonly area: AreaV1 | null;
  readonly contentTargets: readonly (Element | null)[];
  readonly feedback: FeedbackDTO;
  readonly label: string;
}

export function createPinRenderer(options: PinRendererOptions): PinRenderer {
  const { ui, panel, markup } = options;
  const doc = ui.doc;
  const view = doc.defaultView;
  const env: PinRendererEnv = markup?.env ?? {};
  const areas = markup?.areas;
  const rectOf = env.rectOf ?? domRectOf;
  const connected = env.isConnected ?? ((node: Element) => node.isConnected);
  const viewport =
    env.viewport ??
    ((): ViewportSize => ({
      width: doc.documentElement.clientWidth || (view?.innerWidth ?? 0),
      height: doc.documentElement.clientHeight || (view?.innerHeight ?? 0),
    }));
  // A separate layer from the aria-hidden overlay, so the Pins stay in the accessibility tree.
  const layer = el(doc, "div", { className: `${OVERLAY_CLASS} ${PIN_LAYER_CLASS}` });
  ui.shadow.appendChild(layer);
  const pins = new Map<string, Pin>();
  const loop = createPositionLoop(view, measure);
  // Several Pins can watch one element, such as two Group_Items on the same element.
  const watchCount = new Map<Element, number>();
  let destroyed = false;
  let activeId: string | null = null;
  // The Feedback whose Pin is under the pointer, and whose Pin has focus (markup only).
  let pointerId: string | null = null;
  let focusId: string | null = null;
  let hoveredId: string | null = null;

  function watch(nodes: readonly Element[]): void {
    for (const node of nodes) {
      const count = watchCount.get(node) ?? 0;
      watchCount.set(node, count + 1);
      if (count === 0) loop.observe(node);
    }
  }

  function unwatch(nodes: readonly Element[]): void {
    for (const node of nodes) {
      const count = watchCount.get(node);
      if (count === undefined) continue;
      if (count > 1) {
        watchCount.set(node, count - 1);
        continue;
      }
      watchCount.delete(node);
      loop.unobserve(node);
    }
  }

  function markActive(pin: Pin): void {
    const active = pin.id === activeId;
    pin.button.classList.toggle(PIN_ACTIVE_CLASS, active);
    if (active) pin.button.setAttribute("aria-current", "true");
    else pin.button.removeAttribute("aria-current");
  }

  function markEmphasis(pin: Pin): void {
    pin.button.classList.toggle(PIN_EMPHASIS_CLASS, pin.id === hoveredId);
  }

  /** Emphasizes every Pin and Area of the hovered or focused Feedback (Req 7.4, 16.9). */
  function syncHover(): void {
    const next = pointerId ?? focusId;
    if (next === hoveredId) return;
    hoveredId = next;
    for (const pin of pins.values()) markEmphasis(pin);
    areas?.setHovered(next);
  }

  function setActive(feedbackId: string | null): void {
    activeId = feedbackId;
    for (const pin of pins.values()) markActive(pin);
    areas?.setActive(feedbackId);
  }

  /** The Pin center for this frame, or null to hide it, and its Moved state. */
  function locate(pin: Pin, vp: ViewportSize | null): MarkupPinPosition {
    const rect = rectOf(pin.target);
    if (pin.area === null || vp === null) {
      return { point: pinPosition(rect, pin.anchor), moved: false };
    }
    let placement = areas?.placementOf(pin.id, pin.index);
    if (placement === undefined) {
      placement = placeAreaOn(pin.area, pin.target, pin.contentTargets, env);
    }
    return markupPinPosition(placement, rect, pin.anchor, vp);
  }

  function measure(): void {
    const vp = markup === undefined ? null : viewport();
    // Read every box first, then write, so the writes do not force a layout per Pin.
    const results: [Pin, MarkupPinPosition | null][] = [];
    for (const pin of pins.values()) {
      results.push([pin, connected(pin.target) ? locate(pin, vp) : null]);
    }
    for (const [pin, result] of results) {
      if (result !== null && result.moved !== pin.moved) {
        pin.moved = result.moved;
        update(pin);
      }
      if (result === null || result.point === null) {
        pin.button.hidden = true;
        continue;
      }
      const { x, y } = result.point;
      pin.button.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%)`;
      pin.button.hidden = false;
    }
  }

  function create(input: PinInput): Pin {
    const { id } = input;
    const number = el(doc, "span");
    const button = el(doc, "button", {
      className: `${PIN_CLASS} ${INTERACTIVE_CLASS}`,
      attrs: { type: "button", "data-feedback-id": id },
    });
    if (markup !== undefined) button.setAttribute("data-item", String(input.index));
    button.appendChild(number);
    const open = () => {
      panel.openThread(id);
      // Every Pin and Area of the Feedback shows the open thread (Req 7.5, 16.9).
      if (markup !== undefined && !destroyed) setActive(id);
    };
    button.addEventListener("click", open);
    // Keyboard activation is handled here, and the native key-to-click conversion is prevented
    // so a key press opens the thread exactly once (Req 18.5).
    button.addEventListener("keydown", (event) => {
      if (event.isComposing || event.repeat) return;
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      open();
    });
    button.addEventListener("keyup", (event) => {
      if (event.key === " ") event.preventDefault();
    });
    if (markup !== undefined) {
      button.addEventListener("pointerenter", () => {
        pointerId = id;
        syncHover();
      });
      button.addEventListener("pointerleave", () => {
        if (pointerId === id) pointerId = null;
        syncHover();
      });
      button.addEventListener("focus", () => {
        focusId = id;
        syncHover();
      });
      button.addEventListener("blur", () => {
        if (focusId === id) focusId = null;
        syncHover();
      });
    }
    layer.appendChild(button);
    const watched = watchedOf(input.target, input.contentTargets);
    watch(watched);
    const pin: Pin = {
      key: input.key,
      id,
      index: input.index,
      button,
      number,
      check: null,
      badge: null,
      target: input.target,
      anchor: input.anchor,
      area: input.area,
      contentTargets: input.contentTargets,
      watched,
      feedback: input.feedback,
      label: input.label,
      moved: false,
      content: "",
    };
    markActive(pin);
    markEmphasis(pin);
    return pin;
  }

  function update(pin: Pin): void {
    const content = contentKey(pin);
    if (content === pin.content) return;
    pin.content = content;
    const { feedback } = pin;
    const resolved = feedback.status === "Resolved";
    pin.number.textContent = pin.label;
    pin.button.setAttribute(
      "aria-label",
      pinLabel(pin.label, feedback.title, feedback.status, feedback.priority, pin.moved),
    );
    pin.button.setAttribute("data-status", feedback.status);
    pin.button.classList.toggle(PIN_RESOLVED_CLASS, resolved);
    if (pin.moved && pin.badge === null) {
      pin.badge = el(doc, "span", {
        className: PIN_MOVED_CLASS,
        text: PIN_MOVED_GLYPH,
        attrs: { "aria-hidden": "true" },
      });
      pin.number.after(pin.badge);
    } else if (!pin.moved && pin.badge !== null) {
      pin.badge.remove();
      pin.badge = null;
    }
    if (resolved && pin.check === null) {
      pin.check = el(doc, "span", {
        className: PIN_CHECK_CLASS,
        text: PIN_CHECK_GLYPH,
        attrs: { "aria-hidden": "true" },
      });
      pin.button.appendChild(pin.check);
    } else if (!resolved && pin.check !== null) {
      pin.check.remove();
      pin.check = null;
    }
  }

  function removePin(pin: Pin): void {
    unwatch(pin.watched);
    pin.button.remove();
    pins.delete(pin.key);
    // A Feedback whose last Pin is gone can no longer be hovered or focused.
    if (![...pins.values()].some((p) => p.id === pin.id)) {
      if (pointerId === pin.id) pointerId = null;
      if (focusId === pin.id) focusId = null;
      syncHover();
    }
  }

  /** Adds or updates one Pin; returns true when its geometry inputs changed. */
  function sync(input: PinInput): boolean {
    let pin = pins.get(input.key);
    let moved = false;
    if (pin === undefined) {
      pin = create(input);
      pins.set(input.key, pin);
      moved = true;
    } else if (
      pin.target !== input.target ||
      pin.anchor !== input.anchor ||
      pin.area !== input.area ||
      !sameTargets(pin.contentTargets, input.contentTargets)
    ) {
      const watched = watchedOf(input.target, input.contentTargets);
      // Watch the new elements before releasing the old ones, so shared ones stay observed.
      watch(watched);
      unwatch(pin.watched);
      pin.watched = watched;
      pin.target = input.target;
      pin.anchor = input.anchor;
      pin.area = input.area;
      pin.contentTargets = input.contentTargets;
      moved = true;
    }
    pin.feedback = input.feedback;
    pin.label = input.label;
    update(pin);
    return moved;
  }

  /** The Pins of one store item: one per located Group_Item with markup, one at the Anchor without. */
  function inputsOf(item: FeedbackStoreItem<Element>): PinInput[] {
    const { feedback, pinNumber } = item;
    const id = feedback.id;
    if (markup === undefined) {
      const { target, anchor } = item;
      if (target === null || anchor === null) return [];
      const label = String(pinNumber);
      return [
        { key: id, id, index: 0, target, anchor, area: null, contentTargets: [], feedback, label },
      ];
    }
    const items: readonly PinMarkupItem[] = markup.itemsFor(id) ?? [
      { index: 0, anchor: item.anchor, area: null, target: item.target, contentTargets: [] },
    ];
    const inputs: PinInput[] = [];
    for (const groupItem of items) {
      const { index, target, anchor } = groupItem;
      if (target === null || anchor === null) continue;
      inputs.push({
        key: `${id}:${index}`,
        id,
        index,
        target,
        anchor,
        area: groupItem.area,
        contentTargets: [...groupItem.contentTargets],
        feedback,
        // The label depends on the stored position, not on which items resolved (Req 16.8).
        label: pinItemLabel(pinNumber, index, items.length),
      });
    }
    return inputs;
  }

  return {
    render(items) {
      if (destroyed) return;
      const seen = new Set<string>();
      let moved = false;
      for (const item of items) {
        for (const input of inputsOf(item)) {
          if (seen.has(input.key)) continue;
          seen.add(input.key);
          if (sync(input)) moved = true;
        }
      }
      for (const pin of [...pins.values()]) if (!seen.has(pin.key)) removePin(pin);
      if (moved) loop.schedule();
    },
    refresh() {
      if (!destroyed && pins.size > 0) loop.schedule();
    },
    setActive(feedbackId) {
      if (destroyed) return;
      setActive(feedbackId);
    },
    get activeId() {
      return activeId;
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (hoveredId !== null) areas?.setHovered(null);
      loop.destroy();
      watchCount.clear();
      pins.clear();
      layer.remove();
    },
  };
}
