// KeyboardMarkup: Markup without a pointer (annotation-tools design "KeyboardMarkup"; Req 13.1,
// 13.2, 13.3).
//
// A focusable full-viewport `div` (`tabindex="0"`, `role="application"`, `aria-label`) inside
// the closed shadow root, mounted while the Area_Tool or Arrow_Tool is active. It never takes
// pointer input. While it has focus:
//
// - Area_Tool: a 160 by 96 px rectangle (assumed) appears at the viewport center. Arrow keys
//   move it 8 px, Shift+arrow keys resize it 8 px, and Alt makes either step 1 px (assumed).
//   Enter adds it to the MarkupDraft as a Stroke with the `rect` shape.
// - Arrow_Tool: arrow keys move the start point, Enter fixes it, arrow keys move the end point
//   and Enter confirms the Arrow. The fixed start is the draft's active Arrow, so the PaintLayer
//   draws it and the ToolController Escape order cancels it like a pointer Arrow (Req 15.10).
//
// The rectangle and points stay inside the viewport, so `elementsFromPoint` samples at the
// rectangle corners and center (or at the Arrow points) give the stroke host and layer set.
// Each step is announced through the ToolSwitcher live region.
//
// Keys reach the module two ways. Its own `keydown` listener on the focus target handles keys
// at the target phase. The integration may also call `onKeydown` from the ReviewModeHooks
// before the ToolController, which stops handled keys before host capture listeners registered
// after Pinpoint run. Either way, while the target has focus, `active` is true, so pass
// `() => keyboard.active` as the ToolController's `isKeyboardSelectionActive` and Enter
// confirms the keyboard selection instead of running Done.
import { layerOf } from "../area/reference";
import { el } from "../dom";
import {
  KEYBOARD_MARKUP_CLASS,
  KEYBOARD_POINT_CLASS,
  KEYBOARD_RECT_CLASS,
  VISUALLY_HIDDEN_CLASS,
} from "../styles";
import type { SurfacePort } from "../tools/tool-controller";
import { countsText, type PaintingTool } from "../tools/tool-model";
import { isInsideUiRoot, type UiRoot } from "../ui-root";
import {
  MAX_ARROWS,
  MAX_STROKES,
  MIN_ARROW_LENGTH,
  type Arrow,
  type LayerKey,
  type MarkupDraft,
  type RectOf,
} from "./markup-draft";

/** Initial keyboard rectangle size (assumed), CSS px. */
export const KEYBOARD_RECT_WIDTH = 160;
export const KEYBOARD_RECT_HEIGHT = 96;
/** Smallest keyboard rectangle side, CSS px. */
export const KEYBOARD_RECT_MIN = 8;
/** Step of an arrow key, and with Alt held (assumed), CSS px. */
export const KEY_STEP_PX = 8;
export const FINE_STEP_PX = 1;
/** Distance of a new Arrow end point from the fixed start point, CSS px. */
export const ARROW_END_OFFSET_PX = 48;
/** Corner samples are taken this far inside the rectangle, so they hit what it covers. */
const CORNER_INSET_PX = 1;

export type ViewportSize = { readonly width: number; readonly height: number };
/** A keyboard rectangle in viewport px. */
export type KeyRect = {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
};
export type KeyPoint = { readonly x: number; readonly y: number };

/** `rect`: the Area_Tool rectangle. `start` and `end`: the Arrow_Tool points. */
export type KeyboardPhase = "rect" | "start" | "end";

export interface KeyboardMarkupOptions {
  ui: UiRoot;
  /** The one MarkupDraft the ToolController owns. */
  draft: MarkupDraft;
  /** Live-region text. Pass `ToolController.announce`. */
  announce: (text: string) => void;
  /** A Stroke or Arrow was added. Pass `ToolController.markupChanged`. */
  onMarkupChanged?: () => void;
  /** The draft's active Arrow changed without an addition. PaintLayer redraw. */
  onDraw?: () => void;

  // Environment. The defaults read the DOM; tests inject them where jsdom has no layout.
  /** Elements under a point, topmost first. Default: `ui.doc.elementsFromPoint`. */
  elementsAt?: (clientX: number, clientY: number) => readonly Element[];
  /** Host boxes, for host-relative rectangle corners. Default: `getBoundingClientRect`. */
  rectOf?: RectOf;
  viewport?: () => ViewportSize;
}

export interface KeyboardMarkup extends SurfacePort {
  /** The focus target. Connected only while mounted. */
  readonly element: HTMLDivElement;
  readonly tool: PaintingTool | null;
  /** Null while unmounted. */
  readonly phase: KeyboardPhase | null;
  /** The Area_Tool rectangle in viewport px. */
  readonly rect: KeyRect;
  /** The Arrow point the keys move: the start point, or the end point once the start is fixed. */
  readonly point: KeyPoint;
  /** The fixed Arrow start in viewport px, while the end point is being placed. */
  readonly start: KeyPoint | null;
  /** True while the focus target has focus and is not suspended: keyboard Markup owns Enter. */
  readonly active: boolean;
  readonly suspended: boolean;
  /** Ignores keys and leaves the tab order while a Composer is open for the Markup (Req 3.3). */
  setSuspended(suspended: boolean): void;
  /** ReviewModeHooks.onKeydown, before the ToolController. Returns true when it consumed the key. */
  onKeydown(event: KeyboardEvent): boolean;
  destroy(): void;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

/** The step of a direction key, or null for other keys. */
function direction(key: string): [dx: number, dy: number] | null {
  switch (key) {
    case "ArrowLeft":
      return [-1, 0];
    case "ArrowRight":
      return [1, 0];
    case "ArrowUp":
      return [0, -1];
    case "ArrowDown":
      return [0, 1];
  }
  return null;
}

/** The centered initial rectangle, shrunk to fit a small viewport. */
export function initialRect(viewport: ViewportSize): KeyRect {
  const w = Math.max(1, Math.min(KEYBOARD_RECT_WIDTH, viewport.width));
  const h = Math.max(1, Math.min(KEYBOARD_RECT_HEIGHT, viewport.height));
  return {
    x: Math.max(0, Math.round((viewport.width - w) / 2)),
    y: Math.max(0, Math.round((viewport.height - h) / 2)),
    w,
    h,
  };
}

/** Keeps a rectangle inside the viewport: first its size, then its position. */
export function clampRect(r: KeyRect, viewport: ViewportSize): KeyRect {
  const minW = Math.min(KEYBOARD_RECT_MIN, viewport.width);
  const minH = Math.min(KEYBOARD_RECT_MIN, viewport.height);
  const w = clamp(r.w, minW, viewport.width);
  const h = clamp(r.h, minH, viewport.height);
  return { x: clamp(r.x, 0, viewport.width - w), y: clamp(r.y, 0, viewport.height - h), w, h };
}

/** Moves (`resize` false) or resizes (`resize` true) a rectangle by one key step. */
export function stepRect(
  r: KeyRect,
  dx: number,
  dy: number,
  resize: boolean,
  viewport: ViewportSize,
): KeyRect {
  const current = clampRect(r, viewport);
  if (!resize) return clampRect({ ...current, x: current.x + dx, y: current.y + dy }, viewport);
  const minW = Math.min(KEYBOARD_RECT_MIN, viewport.width);
  const minH = Math.min(KEYBOARD_RECT_MIN, viewport.height);
  // The top-left corner stays; the size grows only up to the viewport edge.
  return {
    ...current,
    w: clamp(current.w + dx, minW, viewport.width - current.x),
    h: clamp(current.h + dy, minH, viewport.height - current.y),
  };
}

/** Keeps a point inside the viewport. */
export function clampPoint(p: KeyPoint, viewport: ViewportSize): KeyPoint {
  return { x: clamp(p.x, 0, viewport.width - 1), y: clamp(p.y, 0, viewport.height - 1) };
}

/** The sample points of a rectangle: the center first, then the four corners. */
export function rectSamplePoints(r: KeyRect): KeyPoint[] {
  const inset = Math.min(CORNER_INSET_PX, r.w / 2, r.h / 2);
  const left = r.x + inset;
  const right = r.x + r.w - inset;
  const top = r.y + inset;
  const bottom = r.y + r.h - inset;
  return [
    { x: r.x + r.w / 2, y: r.y + r.h / 2 },
    { x: left, y: top },
    { x: right, y: top },
    { x: left, y: bottom },
    { x: right, y: bottom },
  ];
}

function block(event: Event): void {
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation();
}

const LABELS: Readonly<Record<PaintingTool, string>> = {
  area: "Keyboard area selection",
  arrow: "Keyboard arrow placement",
};

const HINTS: Readonly<Record<PaintingTool, string>> = {
  area:
    "Arrow keys move the rectangle. Shift with arrow keys resizes it. " +
    "Hold Alt for 1 pixel steps. Enter adds it to the markup.",
  arrow:
    "Arrow keys move the start point. Enter fixes it. Arrow keys then move the end point, " +
    "and Enter adds the arrow. Hold Alt for 1 pixel steps. Escape cancels the arrow.",
};

const round = (n: number) => Math.round(n);

export function createKeyboardMarkup(options: KeyboardMarkupOptions): KeyboardMarkup {
  const { ui, draft, announce } = options;
  const doc = ui.doc;
  const view = doc.defaultView;

  const elementsAt =
    options.elementsAt ??
    ((x: number, y: number): readonly Element[] =>
      typeof doc.elementsFromPoint === "function" ? doc.elementsFromPoint(x, y) : []);
  const rectOf: RectOf = options.rectOf ?? ((node) => node.getBoundingClientRect());
  const viewport =
    options.viewport ??
    ((): ViewportSize => ({
      width: doc.documentElement.clientWidth || (view?.innerWidth ?? 0),
      height: doc.documentElement.clientHeight || (view?.innerHeight ?? 0),
    }));

  const hint = el(doc, "span", {
    className: VISUALLY_HIDDEN_CLASS,
    attrs: { id: "pp-keyboard-markup-hint" },
  });
  const rectBox = el(doc, "div", { className: KEYBOARD_RECT_CLASS });
  const startMark = el(doc, "div", {
    className: KEYBOARD_POINT_CLASS,
    attrs: { "data-point": "start" },
  });
  const pointMark = el(doc, "div", {
    className: KEYBOARD_POINT_CLASS,
    attrs: { "data-point": "current" },
  });
  const element = el(
    doc,
    "div",
    {
      className: KEYBOARD_MARKUP_CLASS,
      attrs: {
        tabindex: "0",
        role: "application",
        "aria-describedby": "pp-keyboard-markup-hint",
      },
    },
    [hint, rectBox, startMark, pointMark],
  );

  let tool: PaintingTool | null = null;
  let phase: KeyboardPhase | null = null;
  let suspended = false;
  let destroyed = false;
  let focused = false;
  let listeners: AbortController | null = null;
  let rect: KeyRect = initialRect({ width: 0, height: 0 });
  let point: KeyPoint = { x: 0, y: 0 };
  /** The fixed start of the Arrow being placed, and the draft's active Arrow it began. */
  let start: KeyPoint | null = null;
  let arrow: Arrow | null = null;

  function resetPositions(): void {
    const vp = viewport();
    rect = initialRect(vp);
    point = clampPoint({ x: round(vp.width / 2), y: round(vp.height / 2) }, vp);
  }

  function render(): void {
    const show = focused && !suspended;
    rectBox.hidden = !(show && tool === "area");
    startMark.hidden = !(show && tool === "arrow" && start !== null);
    pointMark.hidden = !(show && tool === "arrow");
    rectBox.style.transform = `translate(${rect.x}px, ${rect.y}px)`;
    rectBox.style.width = `${rect.w}px`;
    rectBox.style.height = `${rect.h}px`;
    if (start !== null) startMark.style.transform = `translate(${start.x}px, ${start.y}px)`;
    pointMark.style.transform = `translate(${point.x}px, ${point.y}px)`;
  }

  function hostElementAt(x: number, y: number): Element | null {
    for (const node of elementsAt(x, y)) if (!isInsideUiRoot(ui, node)) return node;
    return null;
  }

  function fallbackHost(): Element {
    return doc.body ?? doc.documentElement;
  }

  /** The first sampled host and the layer set of all samples (Req 18.1). */
  function sample(points: readonly KeyPoint[]): { host: Element; layers: Set<LayerKey> } {
    const cache = new WeakMap<Element, Element | null>();
    const layers = new Set<LayerKey>();
    let host: Element | null = null;
    for (const p of points) {
      const node = hostElementAt(p.x, p.y);
      if (node === null) continue;
      host ??= node;
      layers.add(layerOf(node, { cache }));
    }
    if (host === null) {
      host = fallbackHost();
      layers.add(layerOf(host, { cache }));
    }
    return { host, layers };
  }

  /** Drops a keyboard Arrow that the draft no longer holds (Escape, a pointer gesture, undo). */
  function sync(): void {
    if (phase === "end" && (arrow === null || draft.activeArrow() !== arrow)) {
      phase = "start";
      start = null;
      arrow = null;
    }
  }

  /** Cancels the keyboard Arrow in progress, if the draft still holds it. */
  function cancelArrow(): boolean {
    const mine = arrow !== null && draft.activeArrow() === arrow;
    if (mine) draft.cancelArrow();
    arrow = null;
    start = null;
    if (phase === "end") phase = "start";
    if (mine) options.onDraw?.();
    return mine;
  }

  function counts(): string {
    return countsText(draft.strokes().length, draft.arrows().length);
  }

  function rectText(prefix: string): string {
    return `${prefix} ${round(rect.w)} by ${round(rect.h)} pixels at ${round(rect.x)}, ${round(rect.y)}.`;
  }

  function moveKey(dx: number, dy: number, shift: boolean): void {
    const vp = viewport();
    if (phase === "rect") {
      const before = rect;
      rect = stepRect(rect, dx, dy, shift, vp);
      const unchanged =
        before.x === rect.x && before.y === rect.y && before.w === rect.w && before.h === rect.h;
      announce(rectText(unchanged ? "At the viewport edge. Rectangle" : "Rectangle"));
      return;
    }
    const before = point;
    point = clampPoint({ x: point.x + dx, y: point.y + dy }, vp);
    const edge = before.x === point.x && before.y === point.y ? "At the viewport edge. " : "";
    if (phase === "end" && start !== null) {
      draft.moveArrow(point.x, point.y);
      options.onDraw?.();
      const length = round(Math.hypot(point.x - start.x, point.y - start.y));
      announce(`${edge}Arrow end at ${point.x}, ${point.y}, length ${length} pixels.`);
    } else {
      announce(`${edge}Arrow start at ${point.x}, ${point.y}.`);
    }
  }

  function confirmRect(): void {
    rect = clampRect(rect, viewport());
    const { host, layers } = sample(rectSamplePoints(rect));
    const box = rectOf(host);
    const result = draft.addStroke({
      host,
      shape: "rect",
      points: [
        rect.x - box.left,
        rect.y - box.top,
        rect.x + rect.w - box.left,
        rect.y + rect.h - box.top,
      ],
      brush: 0,
      layers,
    });
    if (result === "limit_reached") {
      announce(`Limit of ${MAX_STROKES} strokes reached. Undo a stroke to add more.`);
      return;
    }
    options.onMarkupChanged?.();
    announce(`${rectText("Rectangle added,")} ${counts()}`);
  }

  function fixStart(): void {
    const vp = viewport();
    point = clampPoint(point, vp);
    const { host, layers } = sample([point]);
    const [layer] = layers;
    if (draft.beginArrow(host, point.x, point.y, layer!) === "limit_reached") {
      announce(`Limit of ${MAX_ARROWS} arrows reached. Delete or undo an arrow to add more.`);
      return;
    }
    arrow = draft.activeArrow();
    start = point;
    phase = "end";
    // The end point starts a visible distance away: to the right, or to the left at the edge.
    const right = point.x + ARROW_END_OFFSET_PX;
    point = clampPoint(
      { x: right <= vp.width - 1 ? right : point.x - ARROW_END_OFFSET_PX, y: point.y },
      vp,
    );
    draft.moveArrow(point.x, point.y);
    options.onDraw?.();
    announce(
      `Arrow start set at ${start.x}, ${start.y}. Move the end point with the arrow keys, ` +
        `then press Enter. End at ${point.x}, ${point.y}.`,
    );
  }

  function confirmArrow(): void {
    if (start === null) return;
    if (Math.hypot(point.x - start.x, point.y - start.y) < MIN_ARROW_LENGTH) {
      // Checked before `endArrow`, which would discard the Arrow and its fixed start.
      announce(`Arrow too short. Make it at least ${MIN_ARROW_LENGTH} pixels long.`);
      return;
    }
    const { layers } = sample([point]);
    const [layer] = layers;
    const result = draft.endArrow(point.x, point.y, layer);
    arrow = null;
    start = null;
    phase = "start";
    switch (result.kind) {
      case "added":
        options.onMarkupChanged?.();
        announce(`Arrow ${result.index + 1} added. ${counts()}`);
        return;
      case "limit_reached":
        options.onDraw?.();
        announce(`Limit of ${MAX_ARROWS} arrows reached. Delete or undo an arrow to add more.`);
        return;
      case "too_short":
      case "idle":
        options.onDraw?.();
        announce("Arrow cancelled.");
        return;
    }
  }

  /** Handles a key while the focus target has focus. Returns true when the key was used. */
  function handle(event: KeyboardEvent): boolean {
    if (destroyed || tool === null || suspended || event.isComposing) return false;
    if (event.ctrlKey || event.metaKey) return false;
    sync();
    const dir = direction(event.key);
    if (dir !== null) {
      const step = event.altKey ? FINE_STEP_PX : KEY_STEP_PX;
      moveKey(dir[0] * step, dir[1] * step, event.shiftKey);
      render();
      return true;
    }
    if (event.key === "Enter" && !event.shiftKey && !event.altKey) {
      if (phase === "rect") confirmRect();
      else if (phase === "start") fixStart();
      else confirmArrow();
      render();
      return true;
    }
    return false;
  }

  function isOwnTarget(event: Event): boolean {
    if (event.target === element) return true;
    // Closed shadow roots retarget to the host for listeners outside the shadow tree.
    return event.target === ui.host && ui.shadow.activeElement === element;
  }

  function onOwnKeydown(event: KeyboardEvent): void {
    if (handle(event)) {
      block(event);
      return;
    }
    // Escape and other keys may have changed the draft through the ToolController.
    sync();
    render();
  }

  function onFocus(): void {
    focused = true;
    sync();
    const vp = viewport();
    rect = clampRect(rect, vp);
    point = clampPoint(point, vp);
    render();
    if (tool === "area") announce(rectText(`${LABELS.area}. Rectangle`));
    else if (tool === "arrow") {
      announce(
        phase === "end" && start !== null
          ? `${LABELS.arrow}. Arrow end at ${point.x}, ${point.y}.`
          : `${LABELS.arrow}. Arrow start at ${point.x}, ${point.y}.`,
      );
    }
  }

  function onBlur(): void {
    focused = false;
    // An Arrow start fixed from the keyboard is not left half-placed.
    cancelArrow();
    render();
  }

  function attach(): void {
    const ac = new AbortController();
    listeners = ac;
    element.addEventListener("keydown", onOwnKeydown, { signal: ac.signal });
    element.addEventListener("focus", onFocus, { signal: ac.signal });
    element.addEventListener("blur", onBlur, { signal: ac.signal });
  }

  function applyTool(next: PaintingTool): void {
    tool = next;
    phase = next === "area" ? "rect" : "start";
    element.dataset.tool = next;
    element.setAttribute("aria-label", LABELS[next]);
    hint.textContent = HINTS[next];
  }

  const markup: KeyboardMarkup = {
    element,
    get tool() {
      return tool;
    },
    get phase() {
      return phase;
    },
    get rect() {
      return rect;
    },
    get point() {
      return point;
    },
    get start() {
      return start;
    },
    get active() {
      return tool !== null && !suspended && focused && ui.shadow.activeElement === element;
    },
    get suspended() {
      return suspended;
    },

    mount(next) {
      if (destroyed || tool === next) return;
      if (tool !== null) cancelArrow();
      const wasMounted = tool !== null;
      applyTool(next);
      if (!wasMounted) {
        resetPositions();
        // After the overlay, below the Pins, toolbar, Composer and panel, which come later.
        ui.overlay.after(element);
        attach();
      }
      render();
      if (focused) onFocus();
    },

    unmount() {
      if (tool === null) return;
      cancelArrow();
      listeners?.abort();
      listeners = null;
      tool = null;
      phase = null;
      focused = false;
      element.remove();
      render();
    },

    setSuspended(next) {
      if (destroyed || suspended === next) return;
      suspended = next;
      element.setAttribute("tabindex", next ? "-1" : "0");
      if (next) cancelArrow();
      render();
    },

    onKeydown(event) {
      if (!isOwnTarget(event) || !handle(event)) return false;
      block(event);
      return true;
    },

    destroy() {
      if (destroyed) return;
      markup.unmount();
      destroyed = true;
    },
  };
  return markup;
}
