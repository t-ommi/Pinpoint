// PaintLayer: draws the MarkupDraft while Review_Mode is on (annotation-tools design "PaintLayer";
// Req 2.2, 2.3, 2.7, 12.1, 15.2, 15.6, 16.3).
//
// Everything lives in one `pointer-events: none` container inside the closed shadow root,
// directly after the overlay and so under the PaintSurface, Pins, toolbar, Composer and panel:
//
// - a Stroke canvas fixed to the viewport, scaled by `devicePixelRatio`, with CSS opacity 0.4.
//   Strokes and base shapes are drawn opaque, so overlaps do not darken;
// - a separate, fully opaque Arrow canvas: a 3 px accent line over a 5 px light halo, with a
//   14 px arrowhead (Req 15.6);
// - dashed, numbered outlines of the draft Group_Items (Req 16.3);
// - the brush preview ring, the only cursor of the Area_Tool (Req 2.2).
//
// Frames follow the PositionLoop pattern: `draw`, `redraw`, page scroll, viewport resize and
// size changes of the observed hosts share one animation frame, so the layer draws at most once
// per frame (Req 12.1). The scroll and resize listeners exist only while something is drawn,
// because the loop observes exactly the hosts of the drawn Markup. In each frame the layer reads
// each host's box once. During a Stroke it draws only the new segment; it redraws everything
// after a scroll, a resize, a host move, an undo or any other `redraw` (Req 2.3, 2.7).
//
// Integration: PaintSurface `onDraw` is `draw`, `onPointerPosition` is `pointerAt`, and the
// ToolController's `layer` port is this object.
import { tokens } from "@pinpoint/shared";
import { el } from "../dom";
import { createPositionLoop, type PositionLoop } from "../position-loop";
import {
  ARROW_CANVAS_CLASS,
  BRUSH_PREVIEW_CLASS,
  GROUP_OUTLINE_BADGE_CLASS,
  GROUP_OUTLINE_CLASS,
  PAINT_CANVAS_CLASS,
  PAINT_LAYER_CLASS,
  STROKE_CANVAS_CLASS,
} from "../styles";
import type { LayerPort } from "../tools/tool-controller";
import type { UiRoot } from "../ui-root";
import type { Arrow, BaseShape, MarkupDraft, Stroke } from "./markup-draft";

/** Arrow line width in CSS px (Req 15.6). */
export const ARROW_LINE_PX = 3;
/** Width of the light halo under the Arrow line (Req 15.6). */
export const ARROW_HALO_PX = 5;
/** Arrowhead length and width (assumed), CSS px. */
export const ARROW_HEAD_PX = 14;
/** Width of the dark ring under the Arrow selected in the MarkupPanel, CSS px. */
export const ARROW_SELECTED_PX = 9;

/** Canvas colors: canvases cannot read CSS variables, so they take the token values. */
export const PAINT_COLORS = {
  /** Strokes, base shapes, Arrow lines and heads. */
  ink: tokens.color.accent,
  /** Arrow halo, light on dark backgrounds. */
  halo: tokens.color.surface,
  /** Outer ring of the selected Arrow. */
  selected: tokens.color.text,
} as const;

/** The part of a box the layer reads. `DOMRect` satisfies it. */
export type LayerRect = {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
};

export type ViewportSize = { readonly width: number; readonly height: number };

/** The 2D context members the layer uses. `CanvasRenderingContext2D` satisfies it. */
export type PaintContext = Pick<
  CanvasRenderingContext2D,
  | "setTransform"
  | "clearRect"
  | "beginPath"
  | "moveTo"
  | "lineTo"
  | "closePath"
  | "arc"
  | "stroke"
  | "fill"
  | "fillRect"
  | "lineWidth"
  | "lineCap"
  | "lineJoin"
  | "strokeStyle"
  | "fillStyle"
>;

/**
 * One draft Group_Item outline. The narrow input of the GroupDraft (task 9.1): an element whose
 * box the outline follows, an optional box relative to it, and the badge text.
 */
export type GroupOutline = {
  readonly element: Element;
  /** Outline box relative to the element's top-left corner, CSS px. Default: the whole box. */
  readonly box?: LayerRect;
  /** Badge text, for example "2". */
  readonly label: string;
};

export interface PaintLayerOptions {
  ui: UiRoot;
  /** The one MarkupDraft the ToolController owns. */
  draft: MarkupDraft;
  /** Brush preview diameter: the Brush_Size while the Area_Tool is active, otherwise null. */
  previewBrush?: () => number | null;
  /** The Arrow selected in the MarkupPanel, drawn with an extra dark ring. */
  selectedArrow?: () => number | null;

  // Environment. The defaults read the DOM; tests inject them where jsdom has no layout.
  rectOf?: (el: Element) => LayerRect;
  viewport?: () => ViewportSize;
  pixelRatio?: () => number;
  /** Default: `canvas.getContext("2d")`. A null context positions the canvases but draws nothing. */
  getContext?: (canvas: HTMLCanvasElement) => PaintContext | null;
}

export interface PaintLayer extends LayerPort {
  /** The container of the canvases, outlines and brush preview. */
  readonly element: HTMLDivElement;
  readonly strokeCanvas: HTMLCanvasElement;
  readonly arrowCanvas: HTMLCanvasElement;
  readonly preview: HTMLDivElement;
  /** PaintSurface `onDraw`: draws the gesture in progress in the next frame, incrementally. */
  draw(): void;
  /** Draws everything again in the next frame (undo, clear, delete, Escape, tool changes). */
  redraw(): void;
  /** PaintSurface `onPointerPosition`: moves the brush preview to a viewport point. */
  pointerAt(clientX: number, clientY: number): void;
  /** Re-reads `previewBrush`: resizes the preview, or hides it outside the Area_Tool. */
  syncPreview(): void;
  hidePreview(): void;
  /** Replaces the numbered outlines of the draft Group_Items. */
  setGroupItems(items: readonly GroupOutline[]): void;
  /** Removes everything drawn, the container and every listener (Review_Mode off; Req 12.2). */
  clear(): void;
  /** Like `clear`, and refuses further work. Idempotent. */
  destroy(): void;
}

type Point = readonly [number, number];

/** The arrowhead of an Arrow from `(x1, y1)` to `(x2, y2)`: tip, two base corners, base center. */
export function arrowHead(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  size = ARROW_HEAD_PX,
): { tip: Point; left: Point; right: Point; base: Point } | null {
  const length = Math.hypot(x2 - x1, y2 - y1);
  if (!(length > 0)) return null;
  const ux = (x2 - x1) / length;
  const uy = (y2 - y1) / length;
  const head = Math.min(size, length);
  const bx = x2 - ux * head;
  const by = y2 - uy * head;
  const half = head / 2;
  return {
    tip: [x2, y2],
    left: [bx - uy * half, by + ux * half],
    right: [bx + uy * half, by - ux * half],
    base: [bx, by],
  };
}

function defaultGetContext(canvas: HTMLCanvasElement): PaintContext | null {
  try {
    return canvas.getContext("2d");
  } catch {
    return null;
  }
}

export function createPaintLayer(options: PaintLayerOptions): PaintLayer {
  const { ui, draft } = options;
  const doc = ui.doc;
  const view = doc.defaultView;
  const rectOf = options.rectOf ?? ((node: Element): LayerRect => node.getBoundingClientRect());
  const viewport =
    options.viewport ??
    ((): ViewportSize => ({
      width: doc.documentElement.clientWidth || (view?.innerWidth ?? 0),
      height: doc.documentElement.clientHeight || (view?.innerHeight ?? 0),
    }));
  const pixelRatio = options.pixelRatio ?? (() => view?.devicePixelRatio || 1);
  const getContext = options.getContext ?? defaultGetContext;
  const previewBrush = options.previewBrush ?? (() => null);
  const selectedArrow = options.selectedArrow ?? (() => null);

  const aria = { "aria-hidden": "true" };
  const strokeCanvas = el(doc, "canvas", {
    className: `${PAINT_CANVAS_CLASS} ${STROKE_CANVAS_CLASS}`,
    attrs: aria,
  });
  const arrowCanvas = el(doc, "canvas", {
    className: `${PAINT_CANVAS_CLASS} ${ARROW_CANVAS_CLASS}`,
    attrs: aria,
  });
  const outlines = el(doc, "div");
  const preview = el(doc, "div", { className: BRUSH_PREVIEW_CLASS, attrs: { hidden: "" } });
  const element = el(doc, "div", { className: PAINT_LAYER_CLASS, attrs: aria }, [
    strokeCanvas,
    arrowCanvas,
    outlines,
    preview,
  ]);

  const loop: PositionLoop = createPositionLoop(view, frame);
  const observed = new Set<Element>();
  let strokeCtx: PaintContext | null | undefined;
  let arrowCtx: PaintContext | null | undefined;
  let destroyed = false;

  // State of the last frame.
  let full = true;
  let size: { width: number; height: number; ratio: number } | null = null;
  let lastBoxes = new Map<Element, LayerRect>();
  let lastActive: Stroke | null = null;
  /** Points of `lastActive` already on the canvas. */
  let drawnPoints = 0;
  let arrowWasActive = false;

  let groupItems: readonly GroupOutline[] = [];
  const groupNodes: HTMLDivElement[] = [];

  let pointer: { x: number; y: number } | null = null;
  let previewSize: number | null = null;

  /** Keeps the container directly after the overlay, so a later-mounted surface sits above it. */
  function place(): void {
    if (element.previousElementSibling !== ui.overlay) ui.overlay.after(element);
  }

  function contexts(): void {
    if (strokeCtx === undefined) strokeCtx = getContext(strokeCanvas);
    if (arrowCtx === undefined) arrowCtx = getContext(arrowCanvas);
  }

  /** Sizes both canvases to the viewport at the device pixel ratio. Returns true on a change. */
  function fit(): boolean {
    const { width, height } = viewport();
    const read = pixelRatio();
    const ratio = read > 0 ? read : 1;
    if (size !== null && size.width === width && size.height === height && size.ratio === ratio) {
      return false;
    }
    size = { width, height, ratio };
    for (const canvas of [strokeCanvas, arrowCanvas]) {
      canvas.width = Math.max(0, Math.round(width * ratio));
      canvas.height = Math.max(0, Math.round(height * ratio));
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    }
    return true;
  }

  function wipe(ctx: PaintContext, canvas: HTMLCanvasElement): void {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const ratio = size?.ratio ?? 1;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  }

  function ink(ctx: PaintContext, width: number): void {
    ctx.lineWidth = width;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = PAINT_COLORS.ink;
    ctx.fillStyle = PAINT_COLORS.ink;
  }

  /** Draws the points of `s` from point index `from`, offset by the host box. */
  function drawStroke(ctx: PaintContext, s: Stroke, box: LayerRect, from = 0): void {
    const p = s.points;
    const n = Math.floor(p.length / 2);
    if (n === 0) return;
    ink(ctx, s.brush);
    if (s.shape === "rect") {
      if (n < 2) return;
      const x = Math.min(p[0]!, p[2]!);
      const y = Math.min(p[1]!, p[3]!);
      ctx.fillRect(box.left + x, box.top + y, Math.abs(p[2]! - p[0]!), Math.abs(p[3]! - p[1]!));
      return;
    }
    ctx.beginPath();
    if (n === 1) {
      ctx.arc(box.left + p[0]!, box.top + p[1]!, s.brush / 2, 0, Math.PI * 2);
      ctx.fill();
      return;
    }
    const start = Math.max(0, Math.min(from, n - 2));
    ctx.moveTo(box.left + p[start * 2]!, box.top + p[start * 2 + 1]!);
    for (let i = start + 1; i < n; i++) ctx.lineTo(box.left + p[i * 2]!, box.top + p[i * 2 + 1]!);
    ctx.stroke();
  }

  function drawBase(ctx: PaintContext, base: BaseShape, box: LayerRect): void {
    ink(ctx, 1);
    ctx.beginPath();
    for (const polygon of base.polygons) {
      if (polygon.length < 6) continue;
      ctx.moveTo(box.left + polygon[0]!, box.top + polygon[1]!);
      for (let i = 2; i + 1 < polygon.length; i += 2) {
        ctx.lineTo(box.left + polygon[i]!, box.top + polygon[i + 1]!);
      }
      ctx.closePath();
    }
    ctx.fill("evenodd");
  }

  function arrowPath(
    ctx: PaintContext,
    a: Arrow,
    box: LayerRect,
    width: number,
    color: string,
  ): void {
    const x1 = box.left + a.sx;
    const y1 = box.top + a.sy;
    const x2 = box.left + a.ex;
    const y2 = box.top + a.ey;
    const head = arrowHead(x1, y1, x2, y2);
    if (head === null) return;
    ctx.lineWidth = width;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(head.base[0], head.base[1]);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(head.tip[0], head.tip[1]);
    ctx.lineTo(head.left[0], head.left[1]);
    ctx.lineTo(head.right[0], head.right[1]);
    ctx.closePath();
    ctx.fill();
  }

  function drawArrow(ctx: PaintContext, a: Arrow, box: LayerRect, selected: boolean): void {
    // The halo widths widen the head as well: `stroke` on the closed head adds half the width.
    if (selected) {
      arrowPath(ctx, a, box, ARROW_SELECTED_PX, PAINT_COLORS.selected);
      ctx.lineWidth = ARROW_SELECTED_PX - ARROW_LINE_PX;
      ctx.stroke();
    }
    arrowPath(ctx, a, box, ARROW_HALO_PX, PAINT_COLORS.halo);
    ctx.lineWidth = ARROW_HALO_PX - ARROW_LINE_PX;
    ctx.stroke();
    arrowPath(ctx, a, box, ARROW_LINE_PX, PAINT_COLORS.ink);
  }

  function hasContent(): boolean {
    return (
      !draft.isEmpty() ||
      draft.activeStroke() !== null ||
      draft.activeArrow() !== null ||
      groupItems.length > 0 ||
      !preview.hidden
    );
  }

  /** Observes exactly the hosts of the drawn Markup, so listeners exist only while needed. */
  function observe(hosts: ReadonlySet<Element>): void {
    for (const host of [...observed]) {
      if (!hosts.has(host)) {
        observed.delete(host);
        loop.unobserve(host);
      }
    }
    for (const host of hosts) {
      if (!observed.has(host)) {
        observed.add(host);
        loop.observe(host);
      }
    }
  }

  function unobserveAll(): void {
    for (const host of observed) loop.unobserve(host);
    observed.clear();
  }

  function positionOutlines(box: (node: Element) => LayerRect): void {
    groupItems.forEach((item, i) => {
      const node = groupNodes[i]!;
      if (!item.element.isConnected) {
        node.hidden = true;
        return;
      }
      const r = box(item.element);
      const b = item.box ?? { left: 0, top: 0, width: r.width, height: r.height };
      node.style.transform = `translate(${r.left + b.left}px, ${r.top + b.top}px)`;
      node.style.width = `${Math.max(0, b.width)}px`;
      node.style.height = `${Math.max(0, b.height)}px`;
      node.hidden = false;
    });
  }

  /** Empties the canvases, removes the container and resets the frame state. */
  function detach(): void {
    if (strokeCtx) wipe(strokeCtx, strokeCanvas);
    if (arrowCtx) wipe(arrowCtx, arrowCanvas);
    element.remove();
    unobserveAll();
    full = true;
    lastBoxes = new Map();
    lastActive = null;
    drawnPoints = 0;
    arrowWasActive = false;
  }

  /** The PositionLoop measure callback: the one draw of this frame. */
  function frame(): void {
    if (destroyed) return;
    if (!hasContent()) {
      detach();
      return;
    }
    place();
    contexts();
    if (fit()) full = true;

    const strokes = draft.strokes();
    const arrows = draft.arrows();
    const base = draft.base();
    const active = draft.activeStroke();
    const activeArrow = draft.activeArrow();

    // Read each host's box once in this frame.
    const boxes = new Map<Element, LayerRect>();
    const box = (node: Element): LayerRect => {
      let r = boxes.get(node);
      if (r === undefined) {
        r = rectOf(node);
        boxes.set(node, r);
      }
      return r;
    };

    const hosts = new Set<Element>();
    for (const s of strokes) hosts.add(s.host);
    for (const a of arrows) hosts.add(a.host);
    if (base !== null) hosts.add(base.host);
    if (active !== null) hosts.add(active.host);
    if (activeArrow !== null) hosts.add(activeArrow.host);

    // A host that moved (scroll, resize, layout change) needs everything redrawn (Req 2.7).
    for (const host of hosts) {
      if (!host.isConnected) continue;
      const now = box(host);
      const before = lastBoxes.get(host);
      if (before !== undefined && (before.left !== now.left || before.top !== now.top)) full = true;
    }
    // The previous Stroke ended or was replaced. An added Stroke arrives with `redraw`; a
    // cancelled or tiny one must disappear.
    if (lastActive !== null && active !== lastActive) full = true;

    if (strokeCtx) {
      if (full) {
        wipe(strokeCtx, strokeCanvas);
        if (base !== null && base.host.isConnected) drawBase(strokeCtx, base, box(base.host));
        for (const s of strokes) if (s.host.isConnected) drawStroke(strokeCtx, s, box(s.host));
        if (active !== null && active.host.isConnected) {
          drawStroke(strokeCtx, active, box(active.host));
        }
      } else if (active !== null && active.host.isConnected) {
        // Only the new segment: from the last drawn point to the newest (Req 12.1).
        const from = active === lastActive ? drawnPoints - 1 : 0;
        if (active !== lastActive || active.points.length / 2 > drawnPoints) {
          drawStroke(strokeCtx, active, box(active.host), from);
        }
      }
    }
    drawnPoints = active === null ? 0 : Math.floor(active.points.length / 2);

    if (arrowCtx && (full || activeArrow !== null || arrowWasActive)) {
      wipe(arrowCtx, arrowCanvas);
      const selected = selectedArrow();
      arrows.forEach((a, i) => {
        if (a.host.isConnected) drawArrow(arrowCtx!, a, box(a.host), i === selected);
      });
      if (activeArrow !== null && activeArrow.host.isConnected) {
        drawArrow(arrowCtx, activeArrow, box(activeArrow.host), false);
      }
    }

    for (const item of groupItems) hosts.add(item.element);
    positionOutlines(box);
    observe(hosts);

    lastBoxes = boxes;
    lastActive = active;
    arrowWasActive = activeArrow !== null;
    full = false;
  }

  function showPreviewAt(x: number, y: number): void {
    const brush = previewBrush();
    if (brush === null || !(brush > 0)) {
      preview.hidden = true;
      return;
    }
    if (previewSize !== brush) {
      previewSize = brush;
      preview.style.width = `${brush}px`;
      preview.style.height = `${brush}px`;
    }
    preview.style.transform = `translate(${x - brush / 2}px, ${y - brush / 2}px)`;
    if (preview.hidden) {
      preview.hidden = false;
      place();
    }
  }

  function buildOutlines(items: readonly GroupOutline[]): void {
    while (groupNodes.length > items.length) groupNodes.pop()!.remove();
    while (groupNodes.length < items.length) {
      const badge = el(doc, "span", { className: GROUP_OUTLINE_BADGE_CLASS });
      const node = el(doc, "div", { className: GROUP_OUTLINE_CLASS, attrs: { hidden: "" } }, [
        badge,
      ]);
      outlines.appendChild(node);
      groupNodes.push(node);
    }
    items.forEach((item, i) => {
      const badge = groupNodes[i]!.firstElementChild!;
      if (badge.textContent !== item.label) badge.textContent = item.label;
    });
  }

  const layer: PaintLayer = {
    element,
    strokeCanvas,
    arrowCanvas,
    preview,

    draw() {
      if (!destroyed) loop.schedule();
    },

    redraw() {
      if (destroyed) return;
      full = true;
      layer.syncPreview();
      loop.schedule();
    },

    pointerAt(clientX, clientY) {
      if (destroyed) return;
      pointer = { x: clientX, y: clientY };
      showPreviewAt(clientX, clientY);
    },

    syncPreview() {
      if (destroyed) return;
      if (pointer === null) preview.hidden = true;
      else showPreviewAt(pointer.x, pointer.y);
    },

    hidePreview() {
      pointer = null;
      preview.hidden = true;
    },

    setGroupItems(items) {
      if (destroyed) return;
      groupItems = [...items];
      buildOutlines(groupItems);
      loop.schedule();
    },

    clear() {
      if (destroyed) return;
      layer.hidePreview();
      groupItems = [];
      buildOutlines(groupItems);
      detach();
    },

    destroy() {
      if (destroyed) return;
      layer.clear();
      destroyed = true;
      loop.destroy();
    },
  };
  return layer;
}
