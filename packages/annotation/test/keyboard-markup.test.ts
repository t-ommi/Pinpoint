// annotation-tools task 5.8: keyboard Markup. A rectangle moved and resized with arrow keys,
// Shift and Alt and confirmed with Enter; Arrow start and end points placed with arrow keys and
// Enter; host and layer samples from the rectangle corners and center; live-region text
// (Req 13.1, 13.2, 13.3).
//
// jsdom has no layout, so the element lists under a point, the host boxes and the viewport are
// supplied by the test. The ReviewModeController, ToolController, MarkupDraft and keyboard
// Markup are the real code.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clampRect,
  createKeyboardMarkup,
  initialRect,
  rectSamplePoints,
  stepRect,
  type KeyboardMarkup,
} from "../src/paint/keyboard-markup";
import { createMarkupDraft, FLOW, MAX_STROKES, type MarkupDraft } from "../src/paint/markup-draft";
import { createReviewModeController, type ReviewModeController } from "../src/review-mode";
import {
  BASE_STYLES,
  KEYBOARD_MARKUP_CLASS,
  KEYBOARD_POINT_CLASS,
  KEYBOARD_RECT_CLASS,
} from "../src/styles";
import { createToolController, type ToolController } from "../src/tools/tool-controller";
import { createUiRoot, type UiRoot } from "../src/ui-root";

const VIEWPORT = { width: 800, height: 600 };
/** Box of the flow `page` element and of the fixed `header` (the top 40 px of the viewport). */
const PAGE_BOX = { left: 10, top: 20 };
const HEADER_BOX = { left: 0, top: 0 };
const HEADER_HEIGHT = 40;

let ui: UiRoot;
let draft: MarkupDraft;
let keyboard: KeyboardMarkup;
let tools: ToolController;
let reviewMode: ReviewModeController;
let page: HTMLDivElement;
let header: HTMLDivElement;
let doneCalls: number;
let hostKeys: string[];
let hostListeners: AbortController;

const rectOf = (node: Element) => (header.contains(node) ? HEADER_BOX : PAGE_BOX);

function setup(): void {
  keyboard = createKeyboardMarkup({
    ui,
    draft,
    announce: (text) => tools.announce(text),
    onMarkupChanged: () => tools.markupChanged(),
    elementsAt: (_x, y) =>
      y < HEADER_HEIGHT
        ? [ui.host, header, document.body, document.documentElement]
        : [ui.host, page, document.body, document.documentElement],
    rectOf,
    viewport: () => VIEWPORT,
  });
  tools = createToolController({
    ui,
    draft,
    surface: keyboard,
    isKeyboardSelectionActive: () => keyboard.active,
    onDone: () => {
      doneCalls++;
      return "Done ran.";
    },
  });
  reviewMode = createReviewModeController({
    ui,
    hooks: {
      onKeydown: (event) => keyboard.onKeydown(event) || tools.onKeydown(event),
      onEscape: () => tools.onEscape(),
    },
    onChange: (state) => tools.setMode(state),
  });
  reviewMode.enable();
}

/** A keydown on the focus target, as the browser dispatches it from inside the shadow root. */
function press(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    composed: true,
    cancelable: true,
    ...init,
  });
  keyboard.element.dispatchEvent(event);
  return event;
}

function repeat(key: string, times: number, init: KeyboardEventInit = {}): void {
  for (let i = 0; i < times; i++) press(key, init);
}

/** Live-region text; the switcher appends a no-break space to repeat the same text. */
const live = () => (tools.switcher.liveRegion.textContent ?? "").trim();
const rectBox = () => keyboard.element.querySelector<HTMLElement>(`.${KEYBOARD_RECT_CLASS}`)!;
const points = () => [
  ...keyboard.element.querySelectorAll<HTMLElement>(`.${KEYBOARD_POINT_CLASS}`),
];

function focusTool(tool: "area" | "arrow"): void {
  expect(tools.setTool(tool)).toBe(true);
  keyboard.element.focus();
  expect(keyboard.active).toBe(true);
}

beforeEach(() => {
  ui = createUiRoot(document);
  page = document.createElement("div");
  header = document.createElement("div");
  header.style.position = "fixed";
  document.body.append(header, page);
  draft = createMarkupDraft(rectOf);
  doneCalls = 0;
  hostKeys = [];
  hostListeners = new AbortController();
  const signal = hostListeners.signal;
  document.addEventListener("keydown", (e) => hostKeys.push(`doc:${e.key}`), { signal });
  window.addEventListener("keydown", (e) => hostKeys.push(`win:${e.key}`), { signal });
  setup();
});

afterEach(() => {
  hostListeners.abort();
  reviewMode.destroy();
  tools.destroy();
  ui.remove();
  document.body.replaceChildren();
});

describe("pure geometry", () => {
  it("centers the 160 by 96 rectangle and shrinks it for a small viewport", () => {
    expect(initialRect(VIEWPORT)).toEqual({ x: 320, y: 252, w: 160, h: 96 });
    expect(initialRect({ width: 100, height: 50 })).toEqual({ x: 0, y: 0, w: 100, h: 50 });
  });

  it("keeps moved and resized rectangles inside the viewport with an 8 px minimum side", () => {
    const r = { x: 790, y: 590, w: 160, h: 96 };
    expect(clampRect(r, VIEWPORT)).toEqual({ x: 640, y: 504, w: 160, h: 96 });
    const at = { x: 700, y: 0, w: 100, h: 8 };
    expect(stepRect(at, 8, 0, true, VIEWPORT).w).toBe(100);
    expect(stepRect(at, 0, -8, true, VIEWPORT).h).toBe(8);
    expect(stepRect(at, 0, -8, false, VIEWPORT).y).toBe(0);
  });

  it("samples the center first, then the corners 1 px inside", () => {
    expect(rectSamplePoints({ x: 0, y: 0, w: 10, h: 20 })).toEqual([
      { x: 5, y: 10 },
      { x: 1, y: 1 },
      { x: 9, y: 1 },
      { x: 1, y: 19 },
      { x: 9, y: 19 },
    ]);
  });
});

describe("focus target", () => {
  it("is mounted after the overlay only for the painting tools, focusable and labelled", () => {
    expect(keyboard.element.isConnected).toBe(false);
    tools.setTool("area");
    const target = keyboard.element;
    expect(target.isConnected).toBe(true);
    expect(target.previousElementSibling).toBe(ui.overlay);
    expect(target.className).toBe(KEYBOARD_MARKUP_CLASS);
    expect(target.getAttribute("tabindex")).toBe("0");
    expect(target.getAttribute("role")).toBe("application");
    expect(target.getAttribute("aria-label")).toBe("Keyboard area selection");
    const hint = ui.shadow.getElementById(target.getAttribute("aria-describedby")!);
    expect(hint?.textContent).toContain("Shift with arrow keys resizes it");
    expect(
      new RegExp(`\\.${KEYBOARD_MARKUP_CLASS} \\{[^}]*pointer-events: none;`).test(BASE_STYLES),
    ).toBe(true);

    tools.setTool("arrow");
    expect(target.getAttribute("aria-label")).toBe("Keyboard arrow placement");
    tools.setTool("element");
    expect(target.isConnected).toBe(false);
    expect(keyboard.tool).toBeNull();
  });

  it("shows the rectangle only while focused and is not active without focus", () => {
    tools.setTool("area");
    expect(keyboard.active).toBe(false);
    expect(rectBox().hidden).toBe(true);
    keyboard.element.focus();
    expect(keyboard.active).toBe(true);
    expect(rectBox().hidden).toBe(false);
    expect(rectBox().style.transform).toBe("translate(320px, 252px)");
    expect(rectBox().style.width).toBe("160px");
    expect(live()).toBe("Keyboard area selection. Rectangle 160 by 96 pixels at 320, 252.");
    keyboard.element.blur();
    expect(keyboard.active).toBe(false);
    expect(rectBox().hidden).toBe(true);
  });
});

describe("keyboard rectangle (Req 13.1)", () => {
  it("moves 8 px, resizes with Shift, takes 1 px steps with Alt and stops the keys", () => {
    focusTool("area");
    const event = press("ArrowRight");
    expect(event.defaultPrevented).toBe(true);
    expect(keyboard.rect).toEqual({ x: 328, y: 252, w: 160, h: 96 });
    expect(live()).toBe("Rectangle 160 by 96 pixels at 328, 252.");
    press("ArrowDown", { altKey: true });
    expect(keyboard.rect).toEqual({ x: 328, y: 253, w: 160, h: 96 });
    press("ArrowRight", { shiftKey: true });
    expect(keyboard.rect).toEqual({ x: 328, y: 253, w: 168, h: 96 });
    press("ArrowUp", { shiftKey: true, altKey: true });
    expect(keyboard.rect).toEqual({ x: 328, y: 253, w: 168, h: 95 });
    expect(rectBox().style.transform).toBe("translate(328px, 253px)");
    expect(rectBox().style.height).toBe("95px");
    // Handled keys never reach host page listeners.
    expect(hostKeys).toEqual([]);
  });

  it("stays inside the viewport and announces the edge", () => {
    focusTool("area");
    repeat("ArrowLeft", 50);
    expect(keyboard.rect.x).toBe(0);
    expect(live()).toBe("At the viewport edge. Rectangle 160 by 96 pixels at 0, 252.");
    repeat("ArrowUp", 50, { shiftKey: true });
    expect(keyboard.rect.h).toBe(8);
  });

  it("adds a rect Stroke in host coordinates on Enter instead of running Done", () => {
    focusTool("area");
    press("ArrowRight");
    const event = press("Enter");
    expect(event.defaultPrevented).toBe(true);
    expect(doneCalls).toBe(0);
    const [stroke] = draft.strokes();
    expect(draft.strokes()).toHaveLength(1);
    expect(stroke!.shape).toBe("rect");
    expect(stroke!.host).toBe(page);
    expect(stroke!.brush).toBe(0);
    // Viewport corners (328, 252) and (488, 348), relative to the page box at (10, 20).
    expect(stroke!.points).toEqual([318, 232, 478, 328]);
    expect([...stroke!.layers]).toEqual([FLOW]);
    expect(live()).toBe("Rectangle added, 160 by 96 pixels at 328, 252. 1 stroke, 0 arrows.");
    expect(draft.canUndo()).toBe(true);
  });

  it("collects the layer of every corner, so a rectangle over a fixed header has two layers", () => {
    focusTool("area");
    // Top edge at y = 12: the top corners hit the fixed header, the center and bottom the page.
    repeat("ArrowUp", 30);
    expect(keyboard.rect.y).toBe(12);
    press("Enter");
    const [stroke] = draft.strokes();
    expect(stroke!.host).toBe(page);
    expect(new Set(stroke!.layers)).toEqual(new Set([FLOW, header]));
  });

  it("announces the Stroke limit and adds nothing", () => {
    for (let i = 0; i < MAX_STROKES; i++) {
      draft.addStroke({ host: page, points: [0, 0, 10, 10], brush: 8, layers: [FLOW] });
    }
    focusTool("area");
    press("Enter");
    expect(draft.strokes()).toHaveLength(MAX_STROKES);
    expect(live()).toBe("Limit of 50 strokes reached. Undo a stroke to add more.");
  });

  it("leaves Enter to Done when the focus target does not have focus", () => {
    tools.setTool("area");
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    expect(doneCalls).toBe(1);
    expect(draft.strokes()).toHaveLength(0);
  });
});

describe("keyboard Arrow (Req 13.2)", () => {
  it("places the start, then the end, and adds the Arrow on the second Enter", () => {
    focusTool("arrow");
    expect(keyboard.point).toEqual({ x: 400, y: 300 });
    press("ArrowUp");
    press("ArrowUp", { altKey: true });
    expect(keyboard.point).toEqual({ x: 400, y: 291 });
    expect(live()).toBe("Arrow start at 400, 291.");

    press("Enter");
    expect(keyboard.phase).toBe("end");
    expect(keyboard.start).toEqual({ x: 400, y: 291 });
    expect(keyboard.point).toEqual({ x: 448, y: 291 });
    expect(draft.activeArrow()).not.toBeNull();
    expect(points().map((p) => p.hidden)).toEqual([false, false]);
    expect(live()).toContain("Arrow start set at 400, 291.");

    press("ArrowDown");
    expect(live()).toBe("Arrow end at 448, 299, length 49 pixels.");
    press("Enter");
    expect(doneCalls).toBe(0);
    expect(draft.activeArrow()).toBeNull();
    expect(draft.arrows()).toHaveLength(1);
    const [arrow] = draft.arrows();
    expect(arrow).toMatchObject({ host: page, sx: 390, sy: 271, ex: 438, ey: 279 });
    expect([...arrow!.layers]).toEqual([FLOW]);
    expect(live()).toBe("Arrow 1 added. 0 strokes, 1 arrow.");
    expect(keyboard.phase).toBe("start");
    expect(hostKeys).toEqual([]);
  });

  it("refuses an Arrow under 16 px and keeps the fixed start", () => {
    focusTool("arrow");
    press("Enter");
    repeat("ArrowLeft", 5);
    expect(keyboard.point).toEqual({ x: 408, y: 300 });
    press("Enter");
    expect(live()).toBe("Arrow too short. Make it at least 16 pixels long.");
    expect(draft.arrows()).toHaveLength(0);
    expect(keyboard.phase).toBe("end");
    expect(draft.activeArrow()).not.toBeNull();
    repeat("ArrowRight", 2);
    press("Enter");
    expect(draft.arrows()).toHaveLength(1);
  });

  it("samples the end point's layer, so an Arrow into the fixed header has two layers", () => {
    focusTool("arrow");
    press("Enter");
    repeat("ArrowUp", 33);
    expect(keyboard.point.y).toBe(36);
    press("Enter");
    const [arrow] = draft.arrows();
    expect(new Set(arrow!.layers)).toEqual(new Set([FLOW, header]));
  });

  it("is cancelled by the Escape order and by leaving the focus target", () => {
    focusTool("arrow");
    press("Enter");
    expect(tools.escapeSnapshot().arrowInProgress).toBe(true);
    press("Escape");
    expect(draft.activeArrow()).toBeNull();
    expect(keyboard.phase).toBe("start");
    expect(live()).toBe("Arrow cancelled.");
    expect(reviewMode.state.kind).toBe("select");

    press("Enter");
    expect(draft.activeArrow()).not.toBeNull();
    keyboard.element.blur();
    expect(draft.activeArrow()).toBeNull();
    expect(keyboard.start).toBeNull();
  });
});

describe("suspension and teardown", () => {
  it("ignores keys and leaves the tab order while suspended", () => {
    focusTool("area");
    keyboard.setSuspended(true);
    expect(keyboard.element.getAttribute("tabindex")).toBe("-1");
    expect(keyboard.active).toBe(false);
    const event = press("ArrowRight");
    expect(event.defaultPrevented).toBe(false);
    expect(keyboard.rect.x).toBe(320);
    keyboard.setSuspended(false);
    expect(keyboard.element.getAttribute("tabindex")).toBe("0");
  });

  it("removes the target and cancels a keyboard Arrow when Review_Mode turns off", () => {
    focusTool("arrow");
    press("Enter");
    reviewMode.disable();
    expect(keyboard.element.isConnected).toBe(false);
    expect(draft.activeArrow()).toBeNull();
    expect(keyboard.phase).toBeNull();
  });
});
