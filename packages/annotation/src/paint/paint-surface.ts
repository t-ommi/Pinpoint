// PaintSurface: the viewport hit target of the Area_Tool and Arrow_Tool (annotation-tools design
// "PaintSurface"; Req 2.1, 2.6, 2.9, 3.3, 15.1, 18.1, 18.4).
//
// A `div` covering the viewport inside the closed shadow root, mounted only while a painting
// tool is active. It adds no listener to `document` or `window`. Pointer events on it are
// composed, so they reach the ReviewModeController's existing document capture listeners with
// the UiRoot host as target. The integration routes them here first:
//
//   onPointerEvent: (e, ctx) => { if (!surface.onPointerEvent(e)) interceptor.onPointerEvent(e, ctx); }
//   onPointerMove: (e) => void surface.onPointerMove(e),
//
// An event is the surface's when `ui.shadow.elementFromPoint` returns the surface, or when it
// belongs to the pointer of the gesture in progress. Those events are stopped before any host
// listener runs. Toolbar, Pin and Composer events hit other shadow elements and pass untouched.
//
// The surface's own listeners (`wheel`, `lostpointercapture`) sit on the surface element and
// share one AbortController per mount.
import { layerOf } from "../area/reference";
import type { SelectHandler } from "../click-interceptor";
import { el } from "../dom";
import { PAINT_SURFACE_CLASS } from "../styles";
import type { SurfacePort } from "../tools/tool-controller";
import type { PaintingTool } from "../tools/tool-model";
import { isInsideUiRoot, type UiRoot } from "../ui-root";
import type { ArrowResult, LayerKey, MarkupDraft, StrokeResult } from "./markup-draft";

/** Distance from the top or bottom viewport edge that starts auto-scroll (assumed), CSS px. */
export const EDGE_ZONE_PX = 40;
/** Pointer travel between two layer samples (Req 18.1), CSS px. */
export const LAYER_SAMPLE_PX = 8;
/** Pixels per wheel line for `deltaMode` 1, which Firefox uses for mouse wheels. */
export const WHEEL_LINE_PX = 16;

export interface FrameScheduler {
  request(callback: () => void): number;
  cancel(id: number): void;
}

export type ViewportSize = { readonly width: number; readonly height: number };

export interface PaintSurfaceOptions {
  ui: UiRoot;
  /** The one MarkupDraft the ToolController owns. */
  draft: MarkupDraft;
  /** The current Brush_Size, read at each Stroke start. */
  brush: () => number;
  /** A gesture added a Stroke or Arrow. Pass `ToolController.markupChanged`. */
  onMarkupChanged?: () => void;
  /** The draft changed during a gesture, or a gesture ended without adding. PaintLayer redraw. */
  onDraw?: () => void;
  /** Every Stroke result, including `tiny` (select the element there) and `limit_reached`. */
  onStrokeEnd?: (result: StrokeResult) => void;
  /**
   * The Element_Tool selection for a `tiny` gesture: the host element under its last point and
   * that point (Req 3.7). Pass the ClickInterceptor's `onSelect`. The click that follows the
   * gesture is swallowed, so this is the only selection the gesture makes.
   */
  onSelect?: SelectHandler;
  /** Every Arrow result, including `too_short` and `limit_reached`. */
  onArrowEnd?: (result: ArrowResult) => void;
  /** Every pointer position over the surface, for the brush preview. */
  onPointerPosition?: (clientX: number, clientY: number) => void;

  // Environment. The defaults read the DOM; tests inject them where jsdom has no layout.
  /** Hit test inside the shadow root. Default: `ui.shadow.elementFromPoint`. */
  hitTest?: (clientX: number, clientY: number) => Element | null;
  /** Elements under a point, topmost first. Default: `ui.doc.elementsFromPoint`. */
  elementsAt?: (clientX: number, clientY: number) => readonly Element[];
  frames?: FrameScheduler;
  viewport?: () => ViewportSize;
  scrollBy?: (target: Element, dx: number, dy: number) => void;
}

export interface PaintSurface extends SurfacePort {
  readonly element: HTMLDivElement;
  /** The tool the surface is mounted for, or null while unmounted. */
  readonly tool: PaintingTool | null;
  readonly suspended: boolean;
  /** True while a Stroke or Arrow gesture is in progress. */
  readonly drawing: boolean;
  /**
   * Turns the surface off (`pointer-events: none`) while a Composer is open for the Markup,
   * so the region stays fixed until the reviewer cancels (Req 3.3). Cancels a gesture.
   */
  setSuspended(suspended: boolean): void;
  /** ReviewModeHooks.onPointerEvent. Returns true when the event was the surface's and was stopped. */
  onPointerEvent(event: Event): boolean;
  /** ReviewModeHooks.onPointerMove. Returns true when the event was the surface's and was stopped. */
  onPointerMove(event: PointerEvent): boolean;
  /** The topmost host page element at a viewport point, skipping the UiRoot. */
  hostElementAt(clientX: number, clientY: number): Element | null;
  destroy(): void;
}

/** Only the primary button of a mouse or pen starts a Stroke or Arrow (Req 2.9). */
export function isPaintInput(event: { button: number; pointerType?: string }): boolean {
  return event.button === 0 && (event.pointerType === "mouse" || event.pointerType === "pen");
}

/**
 * The auto-scroll step for a pointer at `clientY`: negative near the top edge, positive near the
 * bottom edge, 0 outside both zones. `ceil((40 - distance) / 4)` px per frame, distance clamped
 * at 0, so the step is 1 to 10 px.
 */
export function edgeScrollStep(clientY: number, viewportHeight: number): number {
  const top = Math.max(0, clientY);
  const bottom = Math.max(0, viewportHeight - clientY);
  if (top < EDGE_ZONE_PX && top <= bottom) return -Math.ceil((EDGE_ZONE_PX - top) / 4);
  if (bottom < EDGE_ZONE_PX) return Math.ceil((EDGE_ZONE_PX - bottom) / 4);
  return 0;
}

/** A wheel event's deltas in CSS px. */
export function wheelDeltaPx(
  event: Pick<WheelEvent, "deltaX" | "deltaY" | "deltaMode">,
  viewport: ViewportSize,
): [dx: number, dy: number] {
  if (event.deltaMode === 1) return [event.deltaX * WHEEL_LINE_PX, event.deltaY * WHEEL_LINE_PX];
  if (event.deltaMode === 2) return [event.deltaX * viewport.width, event.deltaY * viewport.height];
  return [event.deltaX, event.deltaY];
}

const SCROLLABLE_OVERFLOW = new Set(["auto", "scroll", "overlay"]);

/** True when `node` is a scroll container that can still scroll by `(dx, dy)` on some axis. */
function canScrollBy(node: Element, style: CSSStyleDeclaration, dx: number, dy: number): boolean {
  if (
    dy !== 0 &&
    SCROLLABLE_OVERFLOW.has(style.overflowY) &&
    node.scrollHeight > node.clientHeight
  ) {
    if (
      dy < 0
        ? node.scrollTop > 0
        : Math.ceil(node.scrollTop + node.clientHeight) < node.scrollHeight
    )
      return true;
  }
  if (dx !== 0 && SCROLLABLE_OVERFLOW.has(style.overflowX) && node.scrollWidth > node.clientWidth) {
    if (
      dx < 0
        ? node.scrollLeft > 0
        : Math.ceil(node.scrollLeft + node.clientWidth) < node.scrollWidth
    )
      return true;
  }
  return false;
}

/**
 * The nearest ancestor of `start` (or `start` itself) below the root scroller that can scroll by
 * `(dx, dy)`, or null when the root scroller is next in the scroll chain. A `position: fixed`
 * element ends the walk, because its scroll chain continues at the viewport.
 */
export function nestedScrollerFor(start: Element, dx: number, dy: number): Element | null {
  const doc = start.ownerDocument;
  const view = doc.defaultView;
  if (view === null) return null;
  const root = doc.scrollingElement ?? doc.documentElement;
  for (let node: Element | null = start; node !== null; node = node.parentElement) {
    if (node === root || node === doc.documentElement) return null;
    const style = view.getComputedStyle(node);
    if (canScrollBy(node, style, dx, dy)) return node;
    if (style.position === "fixed") return null;
  }
  return null;
}

function rootScroller(doc: Document): Element {
  return doc.scrollingElement ?? doc.documentElement;
}

function defaultScrollBy(target: Element, dx: number, dy: number): void {
  if (typeof target.scrollBy === "function") {
    target.scrollBy({ left: dx, top: dy, behavior: "instant" });
  } else {
    target.scrollLeft += dx;
    target.scrollTop += dy;
  }
}

function block(event: Event): void {
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation();
}

type Gesture = {
  readonly tool: PaintingTool;
  readonly pointerId: number;
  readonly host: Element;
  /** Per-Stroke cache of the `fixedContainerOf` walks. */
  readonly cache: WeakMap<Element, Element | null>;
  /** Latest viewport point. */
  x: number;
  y: number;
  /** Pointer travel plus auto-scroll distance since the last layer sample. */
  travel: number;
};

type ShadowHitTest = { elementFromPoint?: (x: number, y: number) => Element | null };
type CoalescingEvent = PointerEvent & { getCoalescedEvents?: () => PointerEvent[] };

export function createPaintSurface(options: PaintSurfaceOptions): PaintSurface {
  const { ui, draft } = options;
  const doc = ui.doc;
  const view = doc.defaultView;

  const hitTest =
    options.hitTest ??
    ((x: number, y: number) => {
      const root = ui.shadow as ShadowRoot & ShadowHitTest;
      return typeof root.elementFromPoint === "function" ? root.elementFromPoint(x, y) : null;
    });
  const elementsAt =
    options.elementsAt ??
    ((x: number, y: number): readonly Element[] =>
      typeof doc.elementsFromPoint === "function" ? doc.elementsFromPoint(x, y) : []);
  const frames: FrameScheduler | null =
    options.frames ??
    (view !== null && typeof view.requestAnimationFrame === "function"
      ? {
          request: (cb) => view.requestAnimationFrame(() => cb()),
          cancel: (id) => view.cancelAnimationFrame(id),
        }
      : null);
  const viewport =
    options.viewport ??
    ((): ViewportSize => ({
      width: doc.documentElement.clientWidth || (view?.innerWidth ?? 0),
      height: doc.documentElement.clientHeight || (view?.innerHeight ?? 0),
    }));
  const scrollBy = options.scrollBy ?? defaultScrollBy;

  const element = el(doc, "div", {
    className: PAINT_SURFACE_CLASS,
    attrs: { "aria-hidden": "true" },
  });

  let tool: PaintingTool | null = null;
  let suspended = false;
  let destroyed = false;
  let listeners: AbortController | null = null;
  let gesture: Gesture | null = null;
  let frame: number | null = null;
  /** Set when a gesture ends: the click that follows it is stopped too. Cleared by pointerdown. */
  let swallowClick = false;

  function hostElementAt(x: number, y: number): Element | null {
    for (const node of elementsAt(x, y)) if (!isInsideUiRoot(ui, node)) return node;
    return null;
  }

  function sampleLayer(g: Gesture, x: number, y: number): LayerKey | undefined {
    const node = hostElementAt(x, y);
    return node === null ? undefined : layerOf(node, { cache: g.cache });
  }

  function capture(pointerId: number): void {
    try {
      element.setPointerCapture?.(pointerId);
    } catch {
      // Synthetic or already released pointers cannot be captured; routing by pointerId still
      // delivers the gesture's events.
    }
  }

  function release(pointerId: number): void {
    try {
      if (element.hasPointerCapture?.(pointerId) === true) element.releasePointerCapture(pointerId);
    } catch {
      // Released already.
    }
  }

  function stopAutoScroll(): void {
    if (frame !== null) frames?.cancel(frame);
    frame = null;
  }

  /** Adds a viewport point to the Stroke and samples its layer every 8 px of travel (Req 18.1). */
  function addStrokePoint(g: Gesture, x: number, y: number, scrolled = 0): void {
    g.travel += Math.hypot(x - g.x, y - g.y) + scrolled;
    g.x = x;
    g.y = y;
    let layer: LayerKey | undefined;
    if (g.travel >= LAYER_SAMPLE_PX) {
      g.travel = 0;
      layer = sampleLayer(g, x, y);
    }
    draft.extendStroke(x, y, layer);
  }

  /** One auto-scroll frame: scroll, then add the still pointer position (Req 2.6, 18.4). */
  function tick(): void {
    frame = null;
    const g = gesture;
    if (g === null || g.tool !== "area" || destroyed) return;
    const step = edgeScrollStep(g.y, viewport().height);
    if (step === 0) return;
    const scroller = nestedScrollerFor(g.host, 0, step) ?? rootScroller(doc);
    const before = scroller.scrollTop;
    scrollBy(scroller, 0, step);
    const moved = scroller.scrollTop - before;
    // The end of the scroll range stops the loop.
    if (moved === 0) return;
    addStrokePoint(g, g.x, g.y, Math.abs(moved));
    options.onDraw?.();
    if (frames !== null) frame = frames.request(tick);
  }

  function updateAutoScroll(g: Gesture): void {
    if (g.tool !== "area" || edgeScrollStep(g.y, viewport().height) === 0) {
      stopAutoScroll();
      return;
    }
    if (frame === null && frames !== null) frame = frames.request(tick);
  }

  function begin(event: PointerEvent): void {
    if (gesture !== null || tool === null || !isPaintInput(event)) return;
    const { clientX: x, clientY: y } = event;
    const host = hostElementAt(x, y);
    if (host === null) return;
    const cache = new WeakMap<Element, Element | null>();
    const layer = layerOf(host, { cache });
    if (tool === "area") {
      if (draft.beginStroke(host, x, y, options.brush(), layer) === "limit_reached") {
        options.onStrokeEnd?.({ kind: "limit_reached" });
        return;
      }
    } else if (draft.beginArrow(host, x, y, layer) === "limit_reached") {
      options.onArrowEnd?.({ kind: "limit_reached" });
      return;
    }
    gesture = { tool, pointerId: event.pointerId, host, cache, x, y, travel: 0 };
    capture(event.pointerId);
    options.onDraw?.();
  }

  function move(g: Gesture, event: PointerEvent): void {
    const list = (event as CoalescingEvent).getCoalescedEvents?.() ?? [];
    const points = list.length > 0 ? list : [event];
    if (g.tool === "area") {
      for (const p of points) addStrokePoint(g, p.clientX, p.clientY);
      updateAutoScroll(g);
    } else {
      g.x = event.clientX;
      g.y = event.clientY;
      draft.moveArrow(g.x, g.y);
    }
    options.onPointerPosition?.(event.clientX, event.clientY);
    options.onDraw?.();
  }

  function report(added: boolean): void {
    if (added) options.onMarkupChanged?.();
    else options.onDraw?.();
  }

  /** Ends the gesture at a viewport point: pointerup, or the last point when capture is lost. */
  function finish(x: number, y: number): void {
    const g = gesture;
    if (g === null) return;
    stopAutoScroll();
    if (g.tool === "area" && (x !== g.x || y !== g.y)) addStrokePoint(g, x, y);
    gesture = null;
    swallowClick = true;
    release(g.pointerId);
    if (g.tool === "area") {
      const result = draft.endStroke();
      report(result.kind === "added");
      options.onStrokeEnd?.(result);
      if (result.kind === "tiny") {
        // A lone gesture under 8 by 8 px is a click: no Area, the Element_Tool selection runs.
        const target = hostElementAt(result.clientX, result.clientY);
        if (target !== null) options.onSelect?.(target, result.clientX, result.clientY);
      }
    } else {
      const result = draft.endArrow(x, y, sampleLayer(g, x, y));
      report(result.kind === "added");
      options.onArrowEnd?.(result);
    }
  }

  /** Drops the gesture in progress without adding it (tool switch, suspend, unmount). */
  function cancelGesture(): void {
    const g = gesture;
    if (g === null) return;
    stopAutoScroll();
    gesture = null;
    release(g.pointerId);
    if (g.tool === "area") draft.cancelStroke();
    else draft.cancelArrow();
    options.onDraw?.();
  }

  function onWheel(event: WheelEvent): void {
    // Ctrl+wheel is pinch or page zoom; the browser handles it.
    if (suspended || event.ctrlKey) return;
    const under = hostElementAt(event.clientX, event.clientY);
    if (under === null) return;
    const [dx, dy] = wheelDeltaPx(event, viewport());
    const scroller = nestedScrollerFor(under, dx, dy);
    // No nested container can scroll: the browser scrolls the root as usual.
    if (scroller === null) return;
    event.preventDefault();
    scrollBy(scroller, dx, dy);
  }

  function onLostCapture(event: PointerEvent): void {
    // After a normal pointerup the gesture has already ended; otherwise it was cancelled.
    if (gesture !== null && event.pointerId === gesture.pointerId) finish(gesture.x, gesture.y);
  }

  function attach(): void {
    const ac = new AbortController();
    listeners = ac;
    element.addEventListener("wheel", onWheel, { passive: false, signal: ac.signal });
    element.addEventListener("lostpointercapture", onLostCapture, { signal: ac.signal });
  }

  function route(event: Event): boolean {
    if (destroyed || tool === null) return false;
    const pointer = event as PointerEvent;
    const type = event.type;
    if (type === "pointerdown") swallowClick = false;

    // The gesture's own pointer, wherever it is now.
    const g = gesture;
    if (g !== null && type.startsWith("pointer") && pointer.pointerId === g.pointerId) {
      block(event);
      if (type === "pointermove") move(g, pointer);
      else if (type === "pointerup") finish(pointer.clientX, pointer.clientY);
      return true;
    }
    // Enter or Space on a focused control, and script `click()` calls, fire a click with
    // `detail` 0 and no pointer position (Chrome reports 0, 0). Such a click never belongs to a
    // gesture or to the surface, so it reaches the toolbar, Pin or panel control (Req 1.5).
    if (type === "click" && (event as MouseEvent).detail === 0) return false;
    if (type === "click" && swallowClick) {
      swallowClick = false;
      block(event);
      return true;
    }
    if (suspended || event.target !== ui.host) return false;
    if (hitTest(pointer.clientX, pointer.clientY) !== element) return false;
    block(event);
    if (type === "pointerdown") begin(pointer);
    else if (type === "pointermove") options.onPointerPosition?.(pointer.clientX, pointer.clientY);
    return true;
  }

  const surface: PaintSurface = {
    element,
    get tool() {
      return tool;
    },
    get suspended() {
      return suspended;
    },
    get drawing() {
      return gesture !== null;
    },

    mount(next) {
      if (destroyed) return;
      if (tool !== null && tool !== next) cancelGesture();
      tool = next;
      element.dataset.tool = next;
      if (!element.isConnected) {
        // Above the overlay, below the Pins, toolbar, Composer and panel, which come later.
        ui.overlay.after(element);
        attach();
      }
    },

    unmount() {
      if (tool === null) return;
      cancelGesture();
      tool = null;
      swallowClick = false;
      listeners?.abort();
      listeners = null;
      element.remove();
    },

    setSuspended(next) {
      if (destroyed || suspended === next) return;
      suspended = next;
      element.toggleAttribute("data-suspended", next);
      if (next) cancelGesture();
    },

    onPointerEvent: route,
    onPointerMove: route,
    hostElementAt,

    destroy() {
      if (destroyed) return;
      surface.unmount();
      destroyed = true;
    },
  };
  return surface;
}
