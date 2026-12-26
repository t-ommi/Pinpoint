import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createClickInterceptor } from "../src/click-interceptor";
import {
  createReviewModeController,
  INTERCEPTED_EVENTS,
  type ReviewModeController,
} from "../src/review-mode";
import { createUiRoot, type UiRoot } from "../src/ui-root";

let ui: UiRoot;
let rm: ReviewModeController;
let onSelect: ReturnType<typeof vi.fn>;

function setup(): void {
  onSelect = vi.fn();
  const interceptor = createClickInterceptor({ ui, onSelect });
  rm = createReviewModeController({
    ui,
    hooks: { onPointerEvent: interceptor.onPointerEvent, onKeydown: interceptor.onKeydown },
  });
}

function rectOf(node: Element, r: { left: number; top: number; width: number; height: number }) {
  node.getBoundingClientRect = () =>
    ({
      ...r,
      x: r.left,
      y: r.top,
      right: r.left + r.width,
      bottom: r.top + r.height,
      toJSON: () => ({}),
    }) as DOMRect;
}

function fire(type: string, target: EventTarget, init: MouseEventInit = {}): MouseEvent {
  const event = new MouseEvent(type, { bubbles: true, composed: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

function enter(target: EventTarget): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    composed: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event;
}

beforeEach(() => {
  ui = createUiRoot(document);
  setup();
});

afterEach(() => {
  rm.destroy();
  ui.remove();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("ClickInterceptor on host elements", () => {
  it("prevents and stops the five pointer and mouse events before host listeners", () => {
    const link = document.body.appendChild(document.createElement("a"));
    link.href = "#somewhere";
    const hostListener = vi.fn();
    const docCapture = vi.fn();
    rm.enable();
    // Added after enable: a later document-level capture listener must not run either.
    for (const type of INTERCEPTED_EVENTS) {
      link.addEventListener(type, hostListener);
      document.body.addEventListener(type, hostListener, { capture: true });
      document.addEventListener(type, docCapture, { capture: true });
    }
    for (const type of INTERCEPTED_EVENTS) {
      const event = fire(type, link);
      expect(event.defaultPrevented, type).toBe(true);
    }
    expect(hostListener).not.toHaveBeenCalled();
    expect(docCapture).not.toHaveBeenCalled();
    expect(location.hash).toBe("");
    for (const type of INTERCEPTED_EVENTS) document.removeEventListener(type, docCapture, true);
  });

  it("selects the target with the click's viewport coordinates on a primary click", () => {
    const button = document.body.appendChild(document.createElement("button"));
    const span = button.appendChild(document.createElement("span"));
    rm.enable();
    fire("click", span, { button: 0, clientX: 12, clientY: 34 });
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(span, 12, 34);
  });

  it("does not select on non-primary clicks or on the other four events", () => {
    const div = document.body.appendChild(document.createElement("div"));
    rm.enable();
    const aux = fire("click", div, { button: 1 });
    expect(aux.defaultPrevented).toBe(true);
    for (const type of INTERCEPTED_EVENTS.filter((t) => t !== "click")) fire(type, div);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("does not submit a form when its submit button is clicked", () => {
    const form = document.body.appendChild(document.createElement("form"));
    const submit = form.appendChild(document.createElement("button"));
    submit.type = "submit";
    const onSubmit = vi.fn((e: Event) => e.preventDefault());
    form.addEventListener("submit", onSubmit);
    rm.enable();
    submit.click();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onSelect).toHaveBeenCalledWith(submit, 0, 0);
  });

  it("selects the focused highlighted element with its center on Enter", () => {
    const button = document.body.appendChild(document.createElement("button"));
    rectOf(button, { left: 10, top: 20, width: 30, height: 40 });
    const hostKey = vi.fn();
    const hostClick = vi.fn();
    button.addEventListener("keydown", hostKey);
    button.addEventListener("click", hostClick);
    rm.enable();
    button.focus();
    expect(rm.highlighted).toBe(button);
    const event = enter(button);
    expect(event.defaultPrevented).toBe(true);
    expect(hostKey).not.toHaveBeenCalled();
    expect(hostClick).not.toHaveBeenCalled();
    expect(onSelect).toHaveBeenCalledWith(button, 25, 40);
    expect(rm.state).toEqual({ kind: "select" });
  });

  it("leaves Enter alone when the focused element is not the highlighted one", () => {
    const a = document.body.appendChild(document.createElement("button"));
    const b = document.body.appendChild(document.createElement("button"));
    rm.enable();
    a.focus();
    fire("pointermove", b);
    expect(rm.highlighted).toBe(b);
    const hostKey = vi.fn();
    a.addEventListener("keydown", hostKey);
    const event = enter(a);
    expect(event.defaultPrevented).toBe(false);
    expect(hostKey).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe("ClickInterceptor and the UiRoot", () => {
  it("passes events inside the UiRoot through untouched", () => {
    const inner = ui.shadow.appendChild(document.createElement("button"));
    const innerListener = vi.fn();
    rm.enable();
    for (const type of INTERCEPTED_EVENTS) inner.addEventListener(type, innerListener);
    inner.addEventListener("keydown", innerListener);
    for (const type of INTERCEPTED_EVENTS) {
      expect(fire(type, inner, { button: 0 }).defaultPrevented, type).toBe(false);
    }
    inner.focus();
    expect(enter(inner).defaultPrevented).toBe(false);
    expect(innerListener).toHaveBeenCalledTimes(INTERCEPTED_EVENTS.length + 1);
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe("ClickInterceptor lifetime", () => {
  it("lets host clicks behave normally while Review_Mode is off", () => {
    const button = document.body.appendChild(document.createElement("button"));
    const hostClick = vi.fn();
    button.addEventListener("click", hostClick);
    expect(fire("click", button).defaultPrevented).toBe(false);
    rm.enable();
    rm.disable();
    const after = fire("click", button);
    expect(after.defaultPrevented).toBe(false);
    expect(hostClick).toHaveBeenCalledTimes(2);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("calls onSelect exactly once per click however many times enable runs", () => {
    // Feature: pinpoint-mvp, Requirement 12.7
    const button = document.body.appendChild(document.createElement("button"));
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 5 }), (enables) => {
        onSelect.mockClear();
        for (let i = 0; i < enables; i++) rm.enable();
        fire("click", button, { button: 0 });
        rm.disable();
        fire("click", button, { button: 0 });
        expect(onSelect).toHaveBeenCalledTimes(1);
      }),
      { numRuns: 20 },
    );
  });
});
