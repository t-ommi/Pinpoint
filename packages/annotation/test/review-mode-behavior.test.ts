// Review_Mode behavior through the public entry point (Req 11.4, 11.6, 11.8, 12.2, 12.6).
// The UiRoot's shadow root is closed, so the test captures it when initAnnotation attaches it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initAnnotation, type AnnotationHandle } from "../src";
import { HIGHLIGHT_CLASS } from "../src/styles";
import { UI_ROOT_TAG } from "../src/ui-root";
import { testHosts } from "./helpers/hosts";

const PROJECT_ID = "6f1c1d3e-2a4b-4c5d-8e9f-0a1b2c3d4e5f";
const originalAttachShadow = Element.prototype.attachShadow;
const originalRaf = window.requestAnimationFrame;
const originalCaf = window.cancelAnimationFrame;

let handle: AnnotationHandle;
let shadow: ShadowRoot;
let frames: Map<number, FrameRequestCallback>;
let nextFrameId = 1;

function flushFrame(): void {
  const pending = [...frames.values()];
  frames.clear();
  for (const cb of pending) cb(0);
}

function outline(): HTMLElement | null {
  return shadow.querySelector<HTMLElement>(`.${HIGHLIGHT_CLASS}`);
}

function hostButton(rect = { left: 10, top: 20, width: 30, height: 40 }): HTMLButtonElement {
  const node = document.body.appendChild(document.createElement("button"));
  node.getBoundingClientRect = () =>
    ({
      ...rect,
      x: rect.left,
      y: rect.top,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      toJSON: () => ({}),
    }) as DOMRect;
  return node;
}

/** An interactive element inside the closed shadow tree, like a Composer field. */
function uiButton(): HTMLButtonElement {
  return shadow.appendChild(document.createElement("button"));
}

function fire(type: string, target: EventTarget, init: MouseEventInit = {}): MouseEvent {
  const event = new MouseEvent(type, { bubbles: true, composed: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

function key(target: EventTarget, k: string): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key: k,
    bubbles: true,
    composed: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event;
}

/** Review_Mode is on exactly when a host click is intercepted. */
function reviewModeOn(): boolean {
  const probe = document.body.appendChild(document.createElement("div"));
  const prevented = fire("click", probe, { button: 0 }).defaultPrevented;
  probe.remove();
  return prevented;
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
  vi.spyOn(Element.prototype, "attachShadow").mockImplementation(function (
    this: Element,
    init: ShadowRootInit,
  ) {
    shadow = originalAttachShadow.call(this, init);
    return shadow;
  });
  handle = initAnnotation({ projectId: PROJECT_ID, ...testHosts(), document });
  expect(shadow.host.localName).toBe(UI_ROOT_TAG);
});

afterEach(() => {
  handle.destroy();
  document.body.replaceChildren();
  window.requestAnimationFrame = originalRaf;
  window.cancelAnimationFrame = originalCaf;
  vi.restoreAllMocks();
});

describe("Escape (Req 11.6, 12.4)", () => {
  it("turns Review_Mode off and removes the outline, after which host clicks work", () => {
    const button = hostButton();
    const hostClick = vi.fn();
    button.addEventListener("click", hostClick);
    handle.enable();
    fire("pointermove", button);
    flushFrame();
    expect(outline()?.hidden).toBe(false);

    key(button, "Escape");
    expect(outline()).toBeNull();
    expect(frames.size).toBe(0);
    expect(fire("click", button, { button: 0 }).defaultPrevented).toBe(false);
    expect(hostClick).toHaveBeenCalledTimes(1);
  });

  it("is harmless while off and Review_Mode can be turned on again afterwards", () => {
    handle.enable();
    key(document.body, "Escape");
    key(document.body, "Escape");
    expect(reviewModeOn()).toBe(false);
    handle.enable();
    expect(reviewModeOn()).toBe(true);
    const button = hostButton();
    fire("pointermove", button);
    flushFrame();
    expect(outline()?.hidden).toBe(false);
  });
});

describe("events inside the UiRoot (Req 12.6)", () => {
  it("lets pointer and key events reach UiRoot elements without preventing them", () => {
    const inner = uiButton();
    const seen: string[] = [];
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "keydown"]) {
      inner.addEventListener(type, (e) => seen.push(e instanceof KeyboardEvent ? e.key : type));
    }
    handle.enable();
    inner.focus();
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
      expect(fire(type, inner, { button: 0 }).defaultPrevented, type).toBe(false);
    }
    for (const k of ["a", " ", "Enter", "Tab"]) {
      expect(key(inner, k).defaultPrevented, k).toBe(false);
    }
    expect(seen).toEqual([
      "pointerdown",
      "mousedown",
      "pointerup",
      "mouseup",
      "click",
      "a",
      " ",
      "Enter",
      "Tab",
    ]);
    expect(reviewModeOn()).toBe(true);
  });

  it("does not select the highlighted host element on Enter while focus is in the UiRoot", () => {
    const button = hostButton();
    const inner = uiButton();
    handle.enable();
    button.focus();
    fire("pointermove", button);
    inner.focus();
    expect(key(inner, "Enter").defaultPrevented).toBe(false);
  });
});

describe("Enter on the focused host element (Req 12.2)", () => {
  it("prevents link navigation and host key handlers, and keeps Review_Mode on", () => {
    const link = document.body.appendChild(document.createElement("a"));
    link.href = "#enter-target";
    const hostKey = vi.fn();
    const hostClick = vi.fn();
    link.addEventListener("keydown", hostKey);
    link.addEventListener("click", hostClick);
    handle.enable();
    link.focus();
    const event = key(link, "Enter");
    expect(event.defaultPrevented).toBe(true);
    expect(hostKey).not.toHaveBeenCalled();
    expect(hostClick).not.toHaveBeenCalled();
    expect(location.hash).toBe("");
    expect(reviewModeOn()).toBe(true);
  });

  it("leaves Enter alone once Review_Mode is off", () => {
    const button = hostButton();
    const hostKey = vi.fn();
    button.addEventListener("keydown", hostKey);
    handle.enable();
    button.focus();
    handle.disable();
    expect(key(button, "Enter").defaultPrevented).toBe(false);
    expect(hostKey).toHaveBeenCalledTimes(1);
  });
});

describe("outline visibility (Req 11.4, 11.8)", () => {
  it("hides the outline when the pointer moves onto an element inside the closed shadow tree", () => {
    const button = hostButton();
    handle.enable();
    fire("pointermove", button);
    flushFrame();
    expect(outline()?.hidden).toBe(false);
    fire("pointermove", uiButton());
    expect(outline()?.hidden).toBe(true);
    flushFrame();
    expect(outline()?.hidden).toBe(true);
  });

  it("hides the outline when focus moves into the UiRoot", () => {
    const button = hostButton();
    const inner = uiButton();
    handle.enable();
    button.focus();
    flushFrame();
    expect(outline()?.hidden).toBe(false);
    inner.focus();
    expect(outline()?.hidden).toBe(true);
    flushFrame();
    expect(outline()?.hidden).toBe(true);
  });

  it("stays hidden after pointer leave until a host element is hovered or focused", () => {
    const a = hostButton({ left: 1, top: 2, width: 3, height: 4 });
    const b = hostButton({ left: 5, top: 6, width: 7, height: 8 });
    handle.enable();
    fire("pointermove", a);
    flushFrame();
    document.documentElement.dispatchEvent(new MouseEvent("pointerleave"));
    expect(outline()?.hidden).toBe(true);
    window.dispatchEvent(new Event("resize"));
    flushFrame();
    expect(outline()?.hidden).toBe(true);

    b.focus();
    flushFrame();
    expect(outline()?.hidden).toBe(false);
    expect(outline()?.style.transform).toBe("translate(5px, 6px)");

    document.documentElement.dispatchEvent(new MouseEvent("pointerleave"));
    expect(outline()?.hidden).toBe(true);
    fire("pointermove", a);
    flushFrame();
    expect(outline()?.hidden).toBe(false);
    expect(outline()?.style.transform).toBe("translate(1px, 2px)");
  });

  it("cancels a pending draw when the pointer leaves before the frame runs", () => {
    const button = hostButton();
    handle.enable();
    fire("pointermove", button);
    document.documentElement.dispatchEvent(new MouseEvent("pointerleave"));
    flushFrame();
    expect(outline()?.hidden).toBe(true);
  });
});
