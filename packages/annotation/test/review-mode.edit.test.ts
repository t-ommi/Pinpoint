// annotation-tools task 5.1: the editMarkup state and the onPointerMove and onEscape hooks.
// The listener set stays the mvp one (annotation-tools Req 1.3).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createReviewModeController,
  type ReviewModeController,
  type ReviewModeOptions,
} from "../src/review-mode";
import { createUiRoot, type UiRoot } from "../src/ui-root";

let ui: UiRoot;
let controllers: ReviewModeController[] = [];

function make(options: ReviewModeOptions): ReviewModeController {
  const rm = createReviewModeController(options);
  controllers.push(rm);
  return rm;
}

function fire(type: string, target: EventTarget): void {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, composed: true, cancelable: true }));
}

function escape(target: EventTarget = document.body): void {
  target.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      composed: true,
      cancelable: true,
    }),
  );
}

function spyListeners() {
  const doc = vi.spyOn(document, "addEventListener");
  const root = vi.spyOn(document.documentElement, "addEventListener");
  const win = vi.spyOn(window, "addEventListener");
  return () => [doc.mock.calls.length, root.mock.calls.length, win.mock.calls.length];
}

beforeEach(() => {
  ui = createUiRoot(document);
});

afterEach(() => {
  for (const rm of controllers) rm.destroy();
  controllers = [];
  ui.remove();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("editMarkup state", () => {
  it("startEdit from off registers the same listener set as enable", () => {
    const countsOf = spyListeners();
    const a = make({ ui });
    a.enable();
    const enableCounts = countsOf();
    a.destroy();
    const before = countsOf();
    const b = make({ ui });
    b.startEdit("f-1");
    const after = countsOf();
    expect(after.map((n, i) => n - before[i]!)).toEqual(enableCounts);
    expect(b.state).toEqual({ kind: "editMarkup", feedbackId: "f-1" });
  });

  it("startEdit while on adds no listener and reports each change", () => {
    const onChange = vi.fn();
    const rm = make({ ui, onChange });
    rm.enable();
    const countsOf = spyListeners();
    rm.startEdit("f-1");
    rm.startEdit("f-1");
    rm.startEdit("f-2");
    rm.startReattach("f-2");
    expect(countsOf()).toEqual([0, 0, 0]);
    rm.disable();
    expect(onChange.mock.calls.map((c) => c[0])).toEqual([
      { kind: "select" },
      { kind: "editMarkup", feedbackId: "f-1" },
      { kind: "editMarkup", feedbackId: "f-2" },
      { kind: "reattach", feedbackId: "f-2" },
      { kind: "off" },
    ]);
  });

  it("disable removes the listeners registered by startEdit", () => {
    const onPointerEvent = vi.fn();
    const rm = make({ ui, hooks: { onPointerEvent } });
    rm.startEdit("f-1");
    fire("click", document.body);
    rm.disable();
    fire("click", document.body);
    expect(onPointerEvent).toHaveBeenCalledTimes(1);
    expect(rm.state).toEqual({ kind: "off" });
  });

  it("startEdit after destroy is a no-op", () => {
    const rm = make({ ui });
    rm.destroy();
    rm.startEdit("f-1");
    expect(rm.state).toEqual({ kind: "off" });
  });
});

describe("onPointerMove and onEscape hooks", () => {
  it("onPointerMove runs from the existing pointermove listener only while on", () => {
    const onPointerMove = vi.fn();
    const rm = make({ ui, hooks: { onPointerMove } });
    fire("pointermove", document.body);
    rm.enable();
    fire("pointermove", document.body);
    expect(onPointerMove).toHaveBeenCalledTimes(1);
    expect(onPointerMove.mock.calls[0]![1]).toBe(rm);
    rm.disable();
    fire("pointermove", document.body);
    expect(onPointerMove).toHaveBeenCalledTimes(1);
  });

  it("onEscape returning true consumes Escape before the Composer and disable", () => {
    const closeComposer = vi.fn();
    const onEscape = vi.fn(() => true);
    const rm = make({ ui, hooks: { onEscape, isComposerOpen: () => true, closeComposer } });
    rm.enable();
    escape();
    expect(onEscape).toHaveBeenCalledTimes(1);
    expect(closeComposer).not.toHaveBeenCalled();
    expect(rm.state).toEqual({ kind: "select" });
  });

  it("onEscape returning false falls through to the mvp order", () => {
    let composerOpen = true;
    const closeComposer = vi.fn(() => (composerOpen = false));
    const onEscape = vi.fn(() => false);
    const rm = make({
      ui,
      hooks: { onEscape, isComposerOpen: () => composerOpen, closeComposer },
    });
    rm.startEdit("f-1");
    escape();
    expect(closeComposer).toHaveBeenCalledTimes(1);
    expect(rm.state).toEqual({ kind: "editMarkup", feedbackId: "f-1" });
    escape();
    expect(rm.state).toEqual({ kind: "off" });
    expect(onEscape).toHaveBeenCalledTimes(2);
  });

  it("onKeydown consuming Escape skips onEscape", () => {
    const onEscape = vi.fn(() => false);
    const rm = make({ ui, hooks: { onKeydown: () => true, onEscape } });
    rm.enable();
    escape();
    expect(onEscape).not.toHaveBeenCalled();
    expect(rm.state).toEqual({ kind: "select" });
  });
});
