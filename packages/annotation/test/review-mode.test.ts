import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createReviewModeController,
  type ReviewModeController,
  type ReviewModeHooks,
  type ReviewModeOptions,
} from "../src/review-mode";
import { HIGHLIGHT_CLASS } from "../src/styles";
import { createUiRoot, type UiRoot } from "../src/ui-root";

let ui: UiRoot;
let controllers: ReviewModeController[] = [];

function make(options: ReviewModeOptions): ReviewModeController {
  const rm = createReviewModeController(options);
  controllers.push(rm);
  return rm;
}
let frames: Map<number, FrameRequestCallback>;
let nextFrameId = 1;
const originalRaf = window.requestAnimationFrame;
const originalCaf = window.cancelAnimationFrame;

function flushFrame(): void {
  const pending = [...frames.values()];
  frames.clear();
  for (const cb of pending) cb(0);
}

function outline(): HTMLElement | null {
  return ui.shadow.querySelector<HTMLElement>(`.${HIGHLIGHT_CLASS}`);
}

function hostElement(rect: { left: number; top: number; width: number; height: number }) {
  const node = document.body.appendChild(document.createElement("button"));
  let current = rect;
  node.getBoundingClientRect = () =>
    ({
      ...current,
      x: current.left,
      y: current.top,
      right: current.left + current.width,
      bottom: current.top + current.height,
      toJSON: () => ({}),
    }) as DOMRect;
  return { node, move: (next: typeof rect) => (current = next) };
}

function pointer(type: string, target: EventTarget): void {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, composed: true, cancelable: true }));
}

beforeEach(() => {
  frames = new Map();
  window.requestAnimationFrame = (cb) => {
    const id = nextFrameId++;
    frames.set(id, cb);
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    frames.delete(id);
  };
  ui = createUiRoot(document);
});

afterEach(() => {
  for (const rm of controllers) rm.destroy();
  controllers = [];
  ui.remove();
  document.body.replaceChildren();
  window.requestAnimationFrame = originalRaf;
  window.cancelAnimationFrame = originalCaf;
  vi.restoreAllMocks();
});

describe("ReviewModeController state and listeners", () => {
  it("registers one capture-phase listener set and enable while on is a no-op", () => {
    const docAdd = vi.spyOn(document, "addEventListener");
    const rootAdd = vi.spyOn(document.documentElement, "addEventListener");
    const winAdd = vi.spyOn(window, "addEventListener");
    const rm = make({ ui });
    rm.enable();
    const counts = [docAdd.mock.calls.length, rootAdd.mock.calls.length, winAdd.mock.calls.length];
    rm.enable();
    rm.enable();
    expect([docAdd.mock.calls.length, rootAdd.mock.calls.length, winAdd.mock.calls.length]).toEqual(
      counts,
    );
    expect(docAdd.mock.calls.map((c) => c[0]).sort()).toEqual(
      [
        "click",
        "focusin",
        "keydown",
        "mousedown",
        "mouseup",
        "pointerdown",
        "pointermove",
        "pointerup",
      ].sort(),
    );
    expect(rootAdd.mock.calls.map((c) => c[0])).toEqual(["pointerleave"]);
    expect(winAdd.mock.calls.map((c) => c[0]).sort()).toEqual(["resize", "scroll"]);
    const signals = new Set<AbortSignal | undefined>();
    for (const call of [...docAdd.mock.calls, ...rootAdd.mock.calls, ...winAdd.mock.calls]) {
      const opts = call[2] as AddEventListenerOptions;
      expect(opts.capture).toBe(true);
      signals.add(opts.signal);
    }
    expect(signals.size).toBe(1);
    expect(rm.state).toEqual({ kind: "select" });
  });

  it("disable aborts every listener and removes the outline", () => {
    const hooks: ReviewModeHooks = { onPointerEvent: vi.fn() };
    const rm = make({ ui, hooks });
    const { node } = hostElement({ left: 1, top: 2, width: 3, height: 4 });
    rm.enable();
    pointer("click", node);
    expect(hooks.onPointerEvent).toHaveBeenCalledTimes(1);
    rm.disable();
    rm.disable();
    expect(rm.state).toEqual({ kind: "off" });
    expect(outline()).toBeNull();
    pointer("click", node);
    pointer("pointermove", node);
    flushFrame();
    expect(hooks.onPointerEvent).toHaveBeenCalledTimes(1);
    expect(outline()).toBeNull();
  });

  it("runs the pointer hook once per event after enable is repeated", () => {
    const onPointerEvent = vi.fn();
    const rm = make({ ui, hooks: { onPointerEvent } });
    rm.enable();
    rm.enable();
    const { node } = hostElement({ left: 0, top: 0, width: 1, height: 1 });
    pointer("click", node);
    expect(onPointerEvent).toHaveBeenCalledTimes(1);
  });

  it("enters reattach(feedbackId) and reports every change", () => {
    const onChange = vi.fn();
    const docAdd = vi.spyOn(document, "addEventListener");
    const rm = make({ ui, onChange });
    rm.startReattach("f-1");
    const registered = docAdd.mock.calls.length;
    rm.enable();
    rm.startReattach("f-2");
    expect(docAdd.mock.calls.length).toBe(registered);
    expect(rm.state).toEqual({ kind: "reattach", feedbackId: "f-2" });
    rm.disable();
    expect(onChange.mock.calls.map((c) => c[0])).toEqual([
      { kind: "reattach", feedbackId: "f-1" },
      { kind: "reattach", feedbackId: "f-2" },
      { kind: "off" },
    ]);
  });

  it("destroy is idempotent and blocks later enable", () => {
    const rm = make({ ui });
    rm.enable();
    rm.destroy();
    rm.destroy();
    rm.enable();
    rm.startReattach("f-1");
    expect(rm.state).toEqual({ kind: "off" });
    expect(outline()).toBeNull();
  });
});

describe("Highlighter", () => {
  it("outlines the pointer target in one animation frame", () => {
    const rm = make({ ui });
    rm.enable();
    const { node } = hostElement({ left: 10, top: 20, width: 30, height: 40 });
    pointer("pointermove", node);
    pointer("pointermove", node);
    expect(frames.size).toBe(1);
    expect(outline()?.hidden).toBe(true);
    flushFrame();
    const box = outline()!;
    expect(box.hidden).toBe(false);
    expect(box.style.transform).toBe("translate(10px, 20px)");
    expect(box.style.width).toBe("30px");
    expect(box.style.height).toBe("40px");
    expect(rm.highlighted).toBe(node);
  });

  it("outlines a keyboard-focused element", () => {
    const rm = make({ ui });
    rm.enable();
    const { node } = hostElement({ left: 5, top: 6, width: 7, height: 8 });
    node.focus();
    flushFrame();
    expect(outline()?.hidden).toBe(false);
    expect(outline()?.style.transform).toBe("translate(5px, 6px)");
  });

  it("follows the element on scroll and resize", () => {
    const rm = make({ ui });
    rm.enable();
    const { node, move } = hostElement({ left: 0, top: 100, width: 50, height: 10 });
    pointer("pointermove", node);
    flushFrame();
    move({ left: 0, top: 60, width: 50, height: 10 });
    window.dispatchEvent(new Event("scroll"));
    flushFrame();
    expect(outline()?.style.transform).toBe("translate(0px, 60px)");
    move({ left: 4, top: 60, width: 80, height: 10 });
    window.dispatchEvent(new Event("resize"));
    flushFrame();
    expect(outline()?.style.transform).toBe("translate(4px, 60px)");
    expect(outline()?.style.width).toBe("80px");
  });

  it("hides for UiRoot targets and on pointer leave", () => {
    const rm = make({ ui });
    rm.enable();
    const { node } = hostElement({ left: 1, top: 1, width: 1, height: 1 });
    pointer("pointermove", node);
    flushFrame();
    pointer("pointermove", ui.host);
    expect(outline()?.hidden).toBe(true);
    expect(rm.highlighted).toBeNull();
    pointer("pointermove", node);
    flushFrame();
    expect(outline()?.hidden).toBe(false);
    document.documentElement.dispatchEvent(new MouseEvent("pointerleave"));
    expect(outline()?.hidden).toBe(true);
    window.dispatchEvent(new Event("scroll"));
    flushFrame();
    expect(outline()?.hidden).toBe(true);
  });

  it("does not change host element rectangles or scroll size", () => {
    const rm = make({ ui });
    const { node } = hostElement({ left: 1, top: 1, width: 1, height: 1 });
    const before = [document.documentElement.scrollWidth, document.documentElement.scrollHeight];
    rm.enable();
    pointer("pointermove", node);
    flushFrame();
    expect(outline()?.parentNode).toBe(ui.overlay);
    expect([document.documentElement.scrollWidth, document.documentElement.scrollHeight]).toEqual(
      before,
    );
  });
});

describe("Escape", () => {
  function escape(): void {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  }

  it("turns Review_Mode off and removes the outline when no Composer is open", () => {
    const rm = make({ ui, hooks: { isComposerOpen: () => false } });
    rm.enable();
    const { node } = hostElement({ left: 1, top: 1, width: 1, height: 1 });
    pointer("pointermove", node);
    flushFrame();
    escape();
    expect(rm.state).toEqual({ kind: "off" });
    expect(outline()).toBeNull();
  });

  it("closes an open Composer instead of turning Review_Mode off", () => {
    const closeComposer = vi.fn();
    const rm = make({
      ui,
      hooks: { isComposerOpen: () => true, closeComposer },
    });
    rm.enable();
    escape();
    expect(closeComposer).toHaveBeenCalledTimes(1);
    expect(rm.state).toEqual({ kind: "select" });
  });
});
