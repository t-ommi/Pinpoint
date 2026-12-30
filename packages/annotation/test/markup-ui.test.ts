// annotation-tools task 5.11: the ToolSwitcher, PaintSurface and Pins working together inside
// the real Review_Mode capture listeners (Req 1.1, 1.2, 1.5, 2.1, 2.6, 2.9, 13.3, 14.2).
//
// This file adds only the cases that tool-switcher.test.ts, tool-controller.test.ts,
// paint-surface.test.ts and keyboard-markup.test.ts do not cover: a real Pin and a real switcher
// button under a mounted surface, live-region text after shortcuts and pointer gestures, Enter
// and Space on focused controls, Arrow_Tool input filtering and the auto-scroll cases at the end
// of the scroll range and in a nested scroll container.
//
// jsdom has no layout, so the shadow hit test, the element lists under a point, the scroll
// metrics and the animation frames are supplied by the test. The ReviewModeController,
// ClickInterceptor, ToolController, ToolSwitcher, PaintSurface, MarkupDraft and PinRenderer are
// the real code.
import type { Anchor, FeedbackDTO } from "@pinpoint/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createClickInterceptor } from "../src/click-interceptor";
import { createMarkupDraft, type MarkupDraft } from "../src/paint/markup-draft";
import { createPaintSurface, type PaintSurface } from "../src/paint/paint-surface";
import { createPinRenderer, type PinRenderer } from "../src/pin-renderer";
import { createReviewModeController, type ReviewModeController } from "../src/review-mode";
import { PIN_CLASS } from "../src/styles";
import { createToolController, type ToolController } from "../src/tools/tool-controller";
import { createUiRoot, type UiRoot } from "../src/ui-root";

const HOST_EVENTS = ["pointerdown", "pointermove", "pointerup", "mousedown", "mouseup", "click"];
const VIEWPORT = { width: 800, height: 600 };
const originalRaf = window.requestAnimationFrame;
const originalCaf = window.cancelAnimationFrame;

let ui: UiRoot;
let draft: MarkupDraft;
let surface: PaintSurface;
let tools: ToolController;
let pins: PinRenderer;
let reviewMode: ReviewModeController;
let page: HTMLDivElement;
/** What `ui.shadow.elementFromPoint` returns. */
let hit: Element | null;
/** What `document.elementsFromPoint` returns, topmost first. */
let under: (x: number, y: number) => Element[];
let frames: Map<number, () => void>;
let nextFrame: number;
let hostListeners: AbortController;
let hostCalls: string[];
let selected: Element[];
let opened: string[];
let doneCalls: number;

function fire(
  target: EventTarget,
  type: string,
  init: { x?: number; y?: number; button?: number; pointerType?: string } = {},
): MouseEvent {
  const event = new MouseEvent(type, {
    bubbles: true,
    composed: true,
    cancelable: true,
    clientX: init.x ?? 100,
    clientY: init.y ?? 100,
    button: init.button ?? 0,
    // A browser reports the click count of pointer clicks; keyboard activation sends 0.
    detail: type === "click" ? 1 : 0,
  });
  if (type.includes("pointer")) {
    Object.defineProperties(event, {
      pointerId: { value: 1 },
      pointerType: { value: init.pointerType ?? "mouse" },
    });
  }
  target.dispatchEvent(event);
  return event;
}

/** The browser's sequence for one press on `target`: pointer, mouse and click events. */
function press(target: EventTarget, init: { button?: number; pointerType?: string } = {}) {
  const events = ["pointerdown", "mousedown", "pointerup", "mouseup", "click"].map((type) =>
    fire(target, type, init),
  );
  return events;
}

function drag(points: [number, number][], init: { pointerType?: string; button?: number } = {}) {
  const [first, ...rest] = points;
  const on = surface.element;
  fire(on, "pointerdown", { ...init, x: first![0], y: first![1] });
  for (const [x, y] of rest) fire(on, "pointermove", { ...init, x, y });
  const [x, y] = points[points.length - 1]!;
  fire(on, "pointerup", { ...init, x, y });
  fire(on, "click", { ...init, x, y });
}

function key(target: EventTarget, k: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key: k,
    bubbles: true,
    composed: true,
    cancelable: true,
    ...init,
  });
  target.dispatchEvent(event);
  return event;
}

/** Gives `node` scroll metrics, with `scrollTop` clamped to the range like a browser. */
function scrollable(node: Element, metrics: { scrollHeight: number; clientHeight: number }) {
  let top = 0;
  Object.defineProperties(node, {
    scrollHeight: { configurable: true, get: () => metrics.scrollHeight },
    clientHeight: { configurable: true, get: () => metrics.clientHeight },
    scrollTop: {
      configurable: true,
      get: () => top,
      set: (v: number) => {
        top = Math.max(0, Math.min(metrics.scrollHeight - metrics.clientHeight, v));
      },
    },
  });
}

function runFrames(): void {
  const pending = [...frames.values()];
  frames.clear();
  for (const cb of pending) cb();
}

/** Live-region text; the switcher appends a no-break space to repeat the same text. */
const live = () => (tools.switcher.liveRegion.textContent ?? "").trim();

function switcherButton(name: string): HTMLButtonElement {
  const found = [...tools.switcher.element.querySelectorAll("button")].find(
    (b) =>
      (b.getAttribute("aria-label") ?? b.textContent) === name && b.closest("[hidden]") === null,
  );
  if (found === undefined) throw new Error(`no visible button "${name}"`);
  return found;
}

const ANCHOR: Anchor = {
  version: 1,
  tagName: "div",
  selector: "div",
  stableAttributes: {},
  ariaLabel: null,
  textExcerpt: null,
  relativeX: 0.5,
  relativeY: 0.5,
  viewportWidth: 800,
  viewportHeight: 600,
};

function feedback(id: string): FeedbackDTO {
  return {
    id,
    projectId: "p",
    pageId: "page",
    canonicalUrl: "https://example.test/",
    authorId: "u",
    authorName: "U",
    title: "Header overlaps",
    body: "Body",
    category: "Other",
    status: "Open",
    anchor: {},
    createdAt: "2024-01-01T00:00:00.000Z",
    resolvedAt: null,
    priority: "None",
    environment: null,
    pinNumber: 1,
    contentVersion: 1,
    editedAt: null,
  };
}

function renderPin(): HTMLButtonElement {
  pins.render([{ feedback: feedback("f-1"), anchor: ANCHOR, pinNumber: 1, target: page }]);
  return ui.shadow.querySelector<HTMLButtonElement>(`.${PIN_CLASS}`)!;
}

beforeEach(() => {
  window.requestAnimationFrame = () => 0;
  window.cancelAnimationFrame = () => {};
  ui = createUiRoot(document);
  page = document.createElement("div");
  document.body.append(page);
  draft = createMarkupDraft(() => ({ left: 0, top: -document.documentElement.scrollTop }));
  hit = null;
  under = () => [ui.host, page, document.body, document.documentElement];
  frames = new Map();
  nextFrame = 0;
  hostCalls = [];
  selected = [];
  opened = [];
  doneCalls = 0;

  surface = createPaintSurface({
    ui,
    draft,
    onMarkupChanged: () => tools.markupChanged(),
    hitTest: () => hit,
    elementsAt: (x, y) => under(x, y),
    frames: {
      request: (cb) => {
        frames.set(++nextFrame, cb);
        return nextFrame;
      },
      cancel: (id) => void frames.delete(id),
    },
    viewport: () => VIEWPORT,
  });
  tools = createToolController({
    ui,
    draft,
    surface,
    onDone: () => {
      doneCalls++;
      return "Done ran.";
    },
  });
  pins = createPinRenderer({ ui, panel: { openThread: (id) => opened.push(id) } });
  const interceptor = createClickInterceptor({ ui, onSelect: (target) => selected.push(target) });
  reviewMode = createReviewModeController({
    ui,
    hooks: {
      onPointerEvent: (event, ctx) => {
        if (!surface.onPointerEvent(event)) interceptor.onPointerEvent(event, ctx);
      },
      onPointerMove: (event) => void surface.onPointerMove(event),
      onKeydown: (event, ctx) => tools.onKeydown(event) || interceptor.onKeydown(event, ctx),
      onEscape: () => tools.onEscape(),
    },
    onChange: (state) => tools.setMode(state),
  });
  reviewMode.enable();

  // Host page listeners registered after Pinpoint's.
  hostListeners = new AbortController();
  const signal = hostListeners.signal;
  for (const type of HOST_EVENTS) {
    document.addEventListener(type, () => hostCalls.push(`doc-capture:${type}`), {
      capture: true,
      signal,
    });
    document.addEventListener(type, () => hostCalls.push(`doc:${type}`), { signal });
  }
});

afterEach(() => {
  hostListeners.abort();
  reviewMode.destroy();
  tools.destroy();
  pins.destroy();
  ui.remove();
  document.body.replaceChildren();
  for (const name of ["scrollHeight", "clientHeight", "scrollTop"])
    Reflect.deleteProperty(document.documentElement, name);
  window.requestAnimationFrame = originalRaf;
  window.cancelAnimationFrame = originalCaf;
  vi.restoreAllMocks();
});

describe("toolbar and Pin events under a mounted surface (Req 2.1)", () => {
  beforeEach(() => {
    expect(tools.setTool("area")).toBe(true);
    expect(surface.tool).toBe("area");
  });

  it("lets a real switcher button switch tools, then paints on the surface again", () => {
    hit = switcherButton("Draw arrow");
    const events = press(hit);
    expect(events.map((e) => e.defaultPrevented)).toEqual([false, false, false, false, false]);
    expect(tools.state.tool).toBe("arrow");
    expect(surface.tool).toBe("arrow");
    expect(draft.isEmpty()).toBe(true);
    expect(selected).toEqual([]);
    expect(hostCalls).toContain("doc-capture:click");

    hostCalls = [];
    hit = surface.element;
    drag([
      [100, 100],
      [160, 100],
    ]);
    expect(draft.arrows()).toHaveLength(1);
    expect(hostCalls).toEqual([]);
  });

  it("passes pointer presses on a Pin untouched and opens its thread once", () => {
    const pin = renderPin();
    hit = pin;
    const events = press(pin);
    expect(events.map((e) => e.defaultPrevented)).toEqual([false, false, false, false, false]);
    expect(opened).toEqual(["f-1"]);
    expect(surface.drawing).toBe(false);
    expect(draft.isEmpty()).toBe(true);
    expect(selected).toEqual([]);
    expect(tools.state.tool).toBe("area");
  });

  it("leaves Enter on a focused Pin to the Pin instead of running Done", () => {
    const pin = renderPin();
    pin.focus();
    expect(ui.shadow.activeElement).toBe(pin);
    key(pin, "Enter");
    expect(opened).toEqual(["f-1"]);
    expect(doneCalls).toBe(0);
  });
});

describe("switcher keyboard access (Req 1.5)", () => {
  it("uses only native, tabbable controls", () => {
    tools.setTool("area");
    const controls = [
      ...tools.switcher.element.querySelectorAll<HTMLElement>("button, input, [tabindex]"),
    ].filter((c) => c.closest("[hidden]") === null);
    expect(controls.length).toBeGreaterThan(0);
    for (const control of controls) {
      expect(["BUTTON", "INPUT"], control.outerHTML).toContain(control.tagName);
      expect(control.tabIndex, control.outerHTML).toBeGreaterThanOrEqual(0);
    }
  });

  it("leaves Enter and Space on a focused tool button to the native activation", () => {
    tools.setTool("area");
    const button = switcherButton("Draw arrow");
    button.focus();
    expect(ui.shadow.activeElement).toBe(button);
    expect(key(button, " ").defaultPrevented).toBe(false);
    expect(key(button, "Enter").defaultPrevented).toBe(false);
    expect(doneCalls).toBe(0);
    expect(tools.state.tool).toBe("area");
    // Letter shortcuts still work while a switcher control has focus.
    expect(key(button, "a").defaultPrevented).toBe(true);
    expect(tools.state.tool).toBe("arrow");
  });
});

describe("live-region text after shortcuts and gestures (Req 13.3)", () => {
  it("announces each shortcut's result and nothing for an unavailable one", () => {
    key(document.body, "b");
    expect(live()).toBe("Lasso tool.");
    // Brush sizes are gone: the bracket keys pass through and announce nothing.
    expect(key(document.body, "]").defaultPrevented).toBe(false);
    expect(live()).toBe("Lasso tool.");
    key(document.body, "g");
    expect(live()).toBe("Group on.");
    key(document.body, "a");
    expect(live()).toBe("Draw arrow tool.");
    expect(key(document.body, "[").defaultPrevented).toBe(false);
    expect(live()).toBe("Draw arrow tool.");
    key(document.body, "v");
    expect(live()).toBe("Select element tool.");
  });

  it("announces the counts after a drawn Lasso and a drawn Arrow, and the Done result", () => {
    tools.setTool("area");
    hit = surface.element;
    drag([
      [100, 100],
      [140, 100],
      [140, 130],
    ]);
    expect(live()).toBe("1 lasso, 0 arrows.");
    tools.setTool("arrow");
    drag([
      [200, 200],
      [260, 200],
    ]);
    expect(live()).toBe("1 lasso, 1 arrow.");
    key(document.body, "Enter");
    expect(doneCalls).toBe(1);
    expect(live()).toBe("Done ran.");
  });

  it("activates the Element_Tool again after Review_Mode is turned off and on (Req 1.2)", () => {
    key(document.body, "b");
    reviewMode.disable();
    reviewMode.enable();
    expect(tools.state.tool).toBe("element");
    expect(switcherButton("Select element").getAttribute("aria-pressed")).toBe("true");
    expect(surface.tool).toBeNull();
  });
});

describe("Arrow_Tool input filtering (Req 2.9)", () => {
  it.each([
    ["secondary button", { button: 2 }],
    ["middle button", { button: 1 }],
    ["touch", { pointerType: "touch" }],
  ])("ignores %s input and keeps it from host handlers", (_name, init) => {
    tools.setTool("arrow");
    hit = surface.element;
    drag(
      [
        [10, 10],
        [90, 10],
      ],
      init,
    );
    expect(draft.isEmpty()).toBe(true);
    expect(draft.activeArrow()).toBeNull();
    expect(hostCalls).toEqual([]);
    expect(selected).toEqual([]);
  });
});

describe("edge auto-scroll (Req 2.6)", () => {
  beforeEach(() => {
    tools.setTool("area");
    hit = surface.element;
  });

  it("stops at the bottom end of the root scroll range and adds no point there", () => {
    scrollable(document.documentElement, { scrollHeight: 620, clientHeight: 600 });
    fire(surface.element, "pointerdown", { x: 100, y: 500 });
    fire(surface.element, "pointermove", { x: 100, y: 590 });
    // 8 px per frame: 8, 16, then the last 4 px of the range.
    runFrames();
    runFrames();
    runFrames();
    expect(document.documentElement.scrollTop).toBe(20);
    expect(frames.size).toBe(1);
    runFrames();
    expect(frames.size).toBe(0);
    expect(draft.activeStroke()!.points).toEqual([
      100, 500, 100, 590, 100, 598, 100, 606, 100, 610,
    ]);
  });

  it("scrolls the stroke host's nested scroll container instead of the root", () => {
    scrollable(document.documentElement, { scrollHeight: 2000, clientHeight: 600 });
    const list = document.createElement("div");
    list.style.overflowY = "auto";
    const item = document.createElement("div");
    list.appendChild(item);
    page.appendChild(list);
    scrollable(list, { scrollHeight: 1000, clientHeight: 200 });
    under = () => [ui.host, item, list, page, document.body, document.documentElement];
    fire(surface.element, "pointerdown", { x: 100, y: 500 });
    fire(surface.element, "pointermove", { x: 100, y: 590 });
    runFrames();
    runFrames();
    expect(list.scrollTop).toBe(16);
    expect(document.documentElement.scrollTop).toBe(0);
    // A turn away from the vertical line gives the Lasso an area.
    fire(surface.element, "pointermove", { x: 160, y: 590 });
    fire(surface.element, "pointerup", { x: 160, y: 590 });
    expect(frames.size).toBe(0);
    expect(draft.strokes()).toHaveLength(1);
  });
});
