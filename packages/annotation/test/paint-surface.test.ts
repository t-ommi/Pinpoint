// annotation-tools task 5.6: PaintSurface routing inside the existing Review_Mode capture
// listeners, pointer filtering, pointer capture, wheel forwarding, edge auto-scroll and layer
// sampling (Req 2.1, 2.6, 2.9, 3.3, 15.1, 18.1, 18.4).
//
// jsdom has no layout, so the hit tests, element lists and scroll metrics are supplied by the
// test. Everything else (the ReviewModeController, ClickInterceptor, MarkupDraft and the
// surface) is the real code.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createClickInterceptor } from "../src/click-interceptor";
import { createMarkupDraft, FLOW, type MarkupDraft } from "../src/paint/markup-draft";
import {
  createPaintSurface,
  edgeScrollStep,
  isPaintInput,
  wheelDeltaPx,
  type PaintSurface,
  type PaintSurfaceOptions,
} from "../src/paint/paint-surface";
import { createReviewModeController, type ReviewModeController } from "../src/review-mode";
import { BASE_STYLES, PAINT_SURFACE_CLASS } from "../src/styles";
import { createUiRoot, type UiRoot } from "../src/ui-root";

const HOST_EVENTS = ["pointerdown", "pointermove", "pointerup", "mousedown", "mouseup", "click"];
const VIEWPORT = { width: 800, height: 600 };

let ui: UiRoot;
let draft: MarkupDraft;
let surface: PaintSurface;
let reviewMode: ReviewModeController;
let page: HTMLDivElement;
let header: HTMLDivElement;
let toolbarButton: HTMLButtonElement;
/** What `ui.shadow.elementFromPoint` returns. */
let hit: Element | null;
/** What `document.elementsFromPoint` returns, topmost first. */
let under: (x: number, y: number) => Element[];
let frames: Map<number, () => void>;
let nextFrame: number;
/** Host page listeners of the current test. */
let hostListeners: AbortController;
let hostCalls: string[];
let selected: Element[];

/** A pointer or mouse event as jsdom can build it: a MouseEvent with the pointer fields added. */
function fire(
  target: EventTarget,
  type: string,
  init: {
    x?: number;
    y?: number;
    button?: number;
    pointerType?: string;
    pointerId?: number;
    detail?: number;
  } = {},
): MouseEvent {
  const event = new MouseEvent(type, {
    bubbles: true,
    composed: true,
    cancelable: true,
    clientX: init.x ?? 100,
    clientY: init.y ?? 100,
    button: init.button ?? 0,
    // A browser reports the click count of pointer clicks; keyboard activation sends 0.
    detail: type === "click" ? (init.detail ?? 1) : 0,
  });
  if (type.includes("pointer")) {
    Object.defineProperties(event, {
      pointerId: { value: init.pointerId ?? 1 },
      pointerType: { value: init.pointerType ?? "mouse" },
    });
  }
  target.dispatchEvent(event);
  return event;
}

/** pointerdown, moves, pointerup and click on the surface, as a browser sends them. */
function drag(points: [number, number][], init: { pointerType?: string; button?: number } = {}) {
  const [first, ...rest] = points;
  const on = surface.element;
  fire(on, "pointerdown", { ...init, x: first![0], y: first![1] });
  for (const [x, y] of rest) fire(on, "pointermove", { ...init, x, y });
  const [x, y] = points[points.length - 1]!;
  fire(on, "pointerup", { ...init, x, y });
  fire(on, "click", { ...init, x, y });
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

function setup(extra: Partial<PaintSurfaceOptions> = {}): void {
  surface = createPaintSurface({
    ui,
    draft,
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
    ...extra,
  });
  const interceptor = createClickInterceptor({ ui, onSelect: (target) => selected.push(target) });
  reviewMode = createReviewModeController({
    ui,
    hooks: {
      onPointerEvent: (event, ctx) => {
        if (!surface.onPointerEvent(event)) interceptor.onPointerEvent(event, ctx);
      },
      onPointerMove: (event) => void surface.onPointerMove(event),
    },
  });
  reviewMode.enable();
  // Host page listeners registered after Pinpoint's: capture on document, bubble on document and
  // window. None of them may see a surface event.
  hostListeners?.abort();
  hostListeners = new AbortController();
  const signal = hostListeners.signal;
  for (const type of HOST_EVENTS) {
    document.addEventListener(type, () => hostCalls.push(`doc-capture:${type}`), {
      capture: true,
      signal,
    });
    document.addEventListener(type, () => hostCalls.push(`doc:${type}`), { signal });
    window.addEventListener(type, () => hostCalls.push(`win:${type}`), { signal });
  }
}

/** Replaces the surface and Review_Mode of the `beforeEach` with ones built from `extra`. */
function restart(extra: Partial<PaintSurfaceOptions>, tool: "area" | "arrow" = "area"): void {
  surface.destroy();
  reviewMode.destroy();
  setup(extra);
  surface.mount(tool);
  hit = surface.element;
}

function runFrames(): void {
  const pending = [...frames.values()];
  frames.clear();
  for (const cb of pending) cb();
}

beforeEach(() => {
  ui = createUiRoot(document);
  page = document.createElement("div");
  header = document.createElement("div");
  header.style.position = "fixed";
  document.body.append(header, page);
  toolbarButton = document.createElement("button");
  ui.shadow.appendChild(toolbarButton);
  draft = createMarkupDraft((node) => ({
    left: 0,
    // Flow content moves up as the root scrolls; the fixed header stays.
    top: header.contains(node) ? 0 : -document.documentElement.scrollTop,
  }));
  hostCalls = [];
  selected = [];
  frames = new Map();
  nextFrame = 0;
  under = () => [ui.host, page, document.body, document.documentElement];
});

afterEach(() => {
  hostListeners?.abort();
  reviewMode?.destroy();
  surface?.destroy();
  ui.remove();
  document.body.replaceChildren();
  // Own scroll metrics defined by `scrollable` on the root.
  for (const name of ["scrollHeight", "clientHeight", "scrollTop"])
    Reflect.deleteProperty(document.documentElement, name);
  vi.restoreAllMocks();
});

describe("mounting", () => {
  it("adds a full-viewport touch-action: none div after the overlay, only while mounted", () => {
    setup();
    expect(surface.element.isConnected).toBe(false);
    surface.mount("area");
    expect(surface.element.previousElementSibling).toBe(ui.overlay);
    expect(surface.element.className).toBe(PAINT_SURFACE_CLASS);
    expect(surface.element.dataset.tool).toBe("area");
    expect(surface.element.getAttribute("aria-hidden")).toBe("true");
    const rule = new RegExp(`\\.${PAINT_SURFACE_CLASS} \\{([^}]*)\\}`).exec(BASE_STYLES)![1]!;
    expect(rule).toContain("touch-action: none;");
    expect(rule).toContain("pointer-events: auto;");
    expect(rule).toContain("inset: 0;");

    surface.mount("arrow");
    expect(surface.element.dataset.tool).toBe("arrow");
    surface.unmount();
    expect(surface.element.isConnected).toBe(false);
    expect(surface.tool).toBeNull();
  });

  it("leaves the Element_Tool path unchanged while unmounted", () => {
    setup();
    hit = surface.element;
    fire(page, "pointerdown");
    fire(page, "click");
    expect(selected).toEqual([page]);
    expect(draft.isEmpty()).toBe(true);
  });
});

describe("routing", () => {
  beforeEach(() => {
    setup();
    surface.mount("area");
    hit = surface.element;
  });

  it("paints a Stroke from a primary mouse drag and stops every event before host handlers", () => {
    const changed = vi.fn();
    restart({ onMarkupChanged: changed });
    fire(surface.element, "mousedown");
    fire(surface.element, "mouseup");
    drag([
      [100, 100],
      [120, 110],
      [140, 130],
    ]);
    expect(draft.strokes()).toHaveLength(1);
    expect(draft.strokes()[0]!.points).toEqual([100, 100, 120, 110, 140, 130]);
    expect(draft.strokes()[0]!.shape).toBe("lasso");
    expect(draft.strokes()[0]!.host).toBe(page);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(hostCalls).toEqual([]);
    expect(selected).toEqual([]);
  });

  it("prevents the default action of surface events", () => {
    const down = fire(surface.element, "pointerdown");
    const up = fire(surface.element, "pointerup");
    expect(down.defaultPrevented).toBe(true);
    expect(up.defaultPrevented).toBe(true);
  });

  it("paints with a pen", () => {
    drag(
      [
        [10, 10],
        [60, 60],
        [10, 60],
      ],
      { pointerType: "pen" },
    );
    expect(draft.strokes()).toHaveLength(1);
  });

  it.each([
    ["secondary button", { button: 2 }],
    ["middle button", { button: 1 }],
    ["touch", { pointerType: "touch" }],
  ])("ignores %s input but still keeps it from host handlers", (_name, init) => {
    drag(
      [
        [10, 10],
        [60, 60],
      ],
      init,
    );
    expect(draft.isEmpty()).toBe(true);
    expect(surface.drawing).toBe(false);
    expect(hostCalls).toEqual([]);
  });

  it("passes toolbar and Pin events untouched", () => {
    const clicked = vi.fn();
    toolbarButton.addEventListener("click", clicked);
    hit = toolbarButton;
    const down = fire(toolbarButton, "pointerdown");
    fire(toolbarButton, "click");
    expect(down.defaultPrevented).toBe(false);
    expect(clicked).toHaveBeenCalledTimes(1);
    expect(draft.isEmpty()).toBe(true);
    expect(hostCalls).toContain("doc-capture:click");
  });

  it("keeps routing the gesture's pointer when it moves over the toolbar, and swallows the click", () => {
    const clicked = vi.fn();
    toolbarButton.addEventListener("click", clicked);
    fire(surface.element, "pointerdown", { x: 10, y: 10 });
    hit = toolbarButton;
    fire(surface.element, "pointermove", { x: 50, y: 10 });
    fire(surface.element, "pointerup", { x: 60, y: 60 });
    fire(toolbarButton, "click", { x: 60, y: 60 });
    expect(draft.strokes()[0]!.points).toEqual([10, 10, 50, 10, 60, 60]);
    expect(clicked).not.toHaveBeenCalled();
    expect(hostCalls).toEqual([]);

    // The next press on the toolbar is an ordinary click again.
    fire(toolbarButton, "pointerdown");
    fire(toolbarButton, "click");
    expect(clicked).toHaveBeenCalledTimes(1);
  });

  it("passes a keyboard-activated click at 0, 0 to the focused control, also after a gesture", () => {
    const clicked = vi.fn();
    toolbarButton.addEventListener("click", clicked);
    // Chrome sends Enter or Space activation as a click with detail 0 at 0, 0, which hit-tests
    // to the surface.
    fire(toolbarButton, "click", { x: 0, y: 0, detail: 0 });
    expect(clicked).toHaveBeenCalledTimes(1);
    drag([
      [10, 10],
      [60, 60],
      [10, 60],
    ]);
    fire(toolbarButton, "click", { x: 0, y: 0, detail: 0 });
    expect(clicked).toHaveBeenCalledTimes(2);
    expect(draft.strokes()).toHaveLength(1);
  });

  it("ignores a second pointer during a gesture", () => {
    fire(surface.element, "pointerdown", { x: 10, y: 10, pointerId: 1 });
    fire(surface.element, "pointerdown", { x: 300, y: 300, pointerId: 2, pointerType: "pen" });
    fire(surface.element, "pointermove", { x: 310, y: 310, pointerId: 2, pointerType: "pen" });
    fire(surface.element, "pointermove", { x: 40, y: 10, pointerId: 1 });
    fire(surface.element, "pointerup", { x: 40, y: 40, pointerId: 1 });
    expect(draft.strokes()).toHaveLength(1);
    expect(draft.strokes()[0]!.points).toEqual([10, 10, 40, 10, 40, 40]);
  });

  it("captures the pointer on pointerdown", () => {
    const captured = vi.fn();
    Object.defineProperty(surface.element, "setPointerCapture", { value: captured });
    fire(surface.element, "pointerdown", { pointerId: 7 });
    expect(captured).toHaveBeenCalledWith(7);
  });

  it("ends the Stroke at its last point when pointer capture is lost", () => {
    fire(surface.element, "pointerdown", { x: 10, y: 10 });
    fire(surface.element, "pointermove", { x: 50, y: 10 });
    fire(surface.element, "pointermove", { x: 50, y: 50 });
    fire(surface.element, "lostpointercapture", { pointerId: 1 });
    expect(surface.drawing).toBe(false);
    expect(draft.strokes()[0]!.points).toEqual([10, 10, 50, 10, 50, 50]);
  });

  it("reports a lone tiny gesture so the Element_Tool selection can run", () => {
    const ends: string[] = [];
    restart({ onStrokeEnd: (r) => ends.push(r.kind) });
    drag([
      [100, 100],
      [102, 103],
    ]);
    expect(ends).toEqual(["tiny"]);
    expect(draft.isEmpty()).toBe(true);
    expect(surface.hostElementAt(102, 103)).toBe(page);
  });

  it("stops routing while suspended for an open Composer, and cancels the gesture", () => {
    fire(surface.element, "pointerdown", { x: 10, y: 10 });
    surface.setSuspended(true);
    expect(surface.drawing).toBe(false);
    expect(surface.element.hasAttribute("data-suspended")).toBe(true);
    expect(BASE_STYLES).toContain(
      `.${PAINT_SURFACE_CLASS}[data-suspended] { pointer-events: none; }`,
    );

    fire(surface.element, "pointerdown", { x: 20, y: 20 });
    fire(surface.element, "pointerup", { x: 80, y: 80 });
    expect(surface.drawing).toBe(false);
    expect(draft.isEmpty()).toBe(true);

    surface.setSuspended(false);
    drag([
      [10, 10],
      [80, 80],
      [10, 80],
    ]);
    expect(draft.strokes()).toHaveLength(1);
  });

  it("drops the gesture on unmount", () => {
    fire(surface.element, "pointerdown", { x: 10, y: 10 });
    surface.unmount();
    expect(draft.activeStroke()).toBeNull();
    expect(surface.drawing).toBe(false);
  });
});

describe("Arrow_Tool", () => {
  it("draws an Arrow and samples the layer at its start and end", () => {
    setup();
    surface.mount("arrow");
    hit = surface.element;
    under = (x) => [ui.host, x < 50 ? header : page];
    drag([
      [10, 10],
      [80, 20],
      [120, 30],
    ]);
    const [arrow] = draft.arrows();
    expect(arrow).toMatchObject({ host: header, sx: 10, sy: 10, ex: 120, ey: 30 });
    expect([...arrow!.layers]).toEqual([header, FLOW]);
    expect(hostCalls).toEqual([]);
  });

  it("reports an Arrow under 16 px as too short", () => {
    const ends: string[] = [];
    setup({ onArrowEnd: (r) => ends.push(r.kind) });
    surface.mount("arrow");
    hit = surface.element;
    drag([
      [10, 10],
      [15, 15],
    ]);
    expect(ends).toEqual(["too_short"]);
    expect(draft.arrows()).toEqual([]);
  });
});

describe("layer sampling", () => {
  beforeEach(() => {
    setup();
    surface.mount("area");
    hit = surface.element;
  });

  it("samples the element under the pointer at pointerdown and after each 8 px of travel", () => {
    const calls: number[] = [];
    under = (x) => {
      calls.push(x);
      return [ui.host, page];
    };
    fire(surface.element, "pointerdown", { x: 0, y: 0 });
    for (let x = 2; x <= 16; x += 2) fire(surface.element, "pointermove", { x, y: 0 });
    expect(calls).toEqual([0, 8, 16]);
  });

  it("records the Fixed_Container of a Stroke that crosses from a fixed header to the page flow", () => {
    under = (x) => [ui.host, x < 50 ? header : page];
    drag([
      [10, 10],
      [30, 10],
      [60, 10],
      [90, 10],
      [90, 60],
    ]);
    const [stroke] = draft.strokes();
    expect(stroke!.host).toBe(header);
    expect(stroke!.layers).toEqual(new Set([header, FLOW]));
  });

  it("reads each element's computed style once per Stroke", () => {
    const inner = document.createElement("span");
    header.appendChild(inner);
    under = () => [ui.host, inner];
    const spy = vi.spyOn(window, "getComputedStyle");
    fire(surface.element, "pointerdown", { x: 0, y: 0 });
    for (let x = 10; x <= 100; x += 10) fire(surface.element, "pointermove", { x, y: 0 });
    const walked = spy.mock.calls.map(([node]) => node);
    expect(walked.filter((node) => node === inner)).toHaveLength(1);
    expect(walked.filter((node) => node === header)).toHaveLength(1);
    expect(draft.activeStroke()!.layers).toEqual(new Set([header]));
  });
});

describe("wheel forwarding", () => {
  let list: HTMLDivElement;
  let item: HTMLDivElement;

  beforeEach(() => {
    setup();
    surface.mount("area");
    hit = surface.element;
    list = document.createElement("div");
    list.style.overflowY = "auto";
    item = document.createElement("div");
    list.appendChild(item);
    page.appendChild(list);
    scrollable(list, { scrollHeight: 1000, clientHeight: 200 });
    under = () => [ui.host, item, list, page, document.body, document.documentElement];
  });

  function wheel(init: WheelEventInit): WheelEvent {
    const event = new WheelEvent("wheel", {
      bubbles: true,
      composed: true,
      cancelable: true,
      clientX: 100,
      clientY: 100,
      ...init,
    });
    surface.element.dispatchEvent(event);
    return event;
  }

  it("scrolls the nested scroll container under the pointer", () => {
    const event = wheel({ deltaY: 120 });
    expect(event.defaultPrevented).toBe(true);
    expect(list.scrollTop).toBe(120);
  });

  it("converts line deltas to pixels", () => {
    wheel({ deltaY: 3, deltaMode: 1 });
    expect(list.scrollTop).toBe(48);
  });

  it("leaves the root scroll to the browser when the container is at the end of its range", () => {
    list.scrollTop = 800;
    const event = wheel({ deltaY: 120 });
    expect(event.defaultPrevented).toBe(false);
    expect(list.scrollTop).toBe(800);
  });

  it("leaves the root scroll to the browser over content with no nested scroller", () => {
    under = () => [ui.host, page, document.body, document.documentElement];
    expect(wheel({ deltaY: 120 }).defaultPrevented).toBe(false);
  });

  it("does not forward past a fixed element", () => {
    const inFixed = document.createElement("span");
    header.appendChild(inFixed);
    // The fixed header is not inside `list`, but a scrollable ancestor above a fixed element
    // would not scroll in a browser either.
    page.appendChild(header);
    page.style.overflowY = "auto";
    scrollable(page, { scrollHeight: 2000, clientHeight: 400 });
    under = () => [ui.host, inFixed];
    expect(wheel({ deltaY: 120 }).defaultPrevented).toBe(false);
    expect(page.scrollTop).toBe(0);
  });

  it("leaves Ctrl+wheel zoom to the browser", () => {
    expect(wheel({ deltaY: 120, ctrlKey: true }).defaultPrevented).toBe(false);
  });

  it("removes the wheel listener on unmount", () => {
    surface.unmount();
    expect(wheel({ deltaY: 120 }).defaultPrevented).toBe(false);
    expect(list.scrollTop).toBe(0);
  });
});

describe("edge auto-scroll", () => {
  beforeEach(() => {
    setup();
    surface.mount("area");
    hit = surface.element;
    scrollable(document.documentElement, { scrollHeight: 2000, clientHeight: 600 });
  });

  it("scrolls the root near the bottom edge and keeps adding the still pointer to the Stroke", () => {
    fire(surface.element, "pointerdown", { x: 100, y: 500 });
    fire(surface.element, "pointermove", { x: 100, y: 590 });
    expect(frames.size).toBe(1);
    runFrames();
    runFrames();
    // 10 px from the edge: ceil((40 - 10) / 4) = 8 px per frame.
    expect(document.documentElement.scrollTop).toBe(16);
    // Each frame adds the same viewport point, now 8 and 16 px further down the page.
    expect(draft.activeStroke()!.points).toEqual([100, 500, 100, 590, 100, 598, 100, 606]);

    fire(surface.element, "pointermove", { x: 100, y: 300 });
    expect(frames.size).toBe(0);
    runFrames();
    expect(document.documentElement.scrollTop).toBe(16);
  });

  it("scrolls up near the top edge and stops at the end of the scroll range", () => {
    document.documentElement.scrollTop = 12;
    fire(surface.element, "pointerdown", { x: 100, y: 300 });
    fire(surface.element, "pointermove", { x: 100, y: 0 });
    runFrames();
    expect(document.documentElement.scrollTop).toBe(2);
    runFrames();
    expect(document.documentElement.scrollTop).toBe(0);
    runFrames();
    expect(frames.size).toBe(0);
  });

  it("stops on pointerup", () => {
    fire(surface.element, "pointerdown", { x: 100, y: 500 });
    fire(surface.element, "pointermove", { x: 100, y: 590 });
    fire(surface.element, "pointerup", { x: 100, y: 590 });
    runFrames();
    expect(document.documentElement.scrollTop).toBe(0);
  });

  it("does not auto-scroll for the Arrow_Tool", () => {
    surface.mount("arrow");
    fire(surface.element, "pointerdown", { x: 100, y: 500 });
    fire(surface.element, "pointermove", { x: 100, y: 590 });
    expect(frames.size).toBe(0);
  });
});

describe("pure helpers", () => {
  it("accepts only the primary button of a mouse or pen", () => {
    expect(isPaintInput({ button: 0, pointerType: "mouse" })).toBe(true);
    expect(isPaintInput({ button: 0, pointerType: "pen" })).toBe(true);
    expect(isPaintInput({ button: 0, pointerType: "touch" })).toBe(false);
    expect(isPaintInput({ button: 1, pointerType: "mouse" })).toBe(false);
    expect(isPaintInput({ button: 2, pointerType: "pen" })).toBe(false);
    expect(isPaintInput({ button: 5, pointerType: "pen" })).toBe(false);
  });

  it("computes the edge step from the distance to the nearest edge", () => {
    expect(edgeScrollStep(300, 600)).toBe(0);
    expect(edgeScrollStep(40, 600)).toBe(0);
    expect(edgeScrollStep(39, 600)).toBe(-1);
    expect(edgeScrollStep(0, 600)).toBe(-10);
    expect(edgeScrollStep(-20, 600)).toBe(-10);
    expect(edgeScrollStep(561, 600)).toBe(1);
    expect(edgeScrollStep(600, 600)).toBe(10);
    expect(edgeScrollStep(700, 600)).toBe(10);
  });

  it("converts wheel delta modes to pixels", () => {
    expect(wheelDeltaPx({ deltaX: 1, deltaY: 2, deltaMode: 0 }, VIEWPORT)).toEqual([1, 2]);
    expect(wheelDeltaPx({ deltaX: 1, deltaY: 2, deltaMode: 1 }, VIEWPORT)).toEqual([16, 32]);
    expect(wheelDeltaPx({ deltaX: 1, deltaY: 1, deltaMode: 2 }, VIEWPORT)).toEqual([800, 600]);
  });
});
