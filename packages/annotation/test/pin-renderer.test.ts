// PinRenderer and PositionLoop (Req 18.1, 18.3, 18.5, 18.6, 18.7, 18.9, 18.10).
import { STATUSES, type Anchor, type FeedbackDTO, type Status } from "@pinpoint/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initAnnotation } from "../src";
import type { FeedbackStoreItem } from "../src/feedback-store";
import {
  createPinRenderer,
  PIN_CHECK_GLYPH,
  pinLabel,
  pinPosition,
  type PinRenderer,
} from "../src/pin-renderer";
import { PIN_CLASS, PIN_RESOLVED_CLASS } from "../src/styles";
import { createUiRoot, type UiRoot } from "../src/ui-root";
import { testHosts } from "./helpers/hosts";

const IN_PROGRESS = STATUSES[1];

const PROJECT_ID = "6f1c1d3e-2a4b-4c5d-8e9f-0a1b2c3d4e5f";
const originalRaf = window.requestAnimationFrame;
const originalCaf = window.cancelAnimationFrame;
const originalAttachShadow = Element.prototype.attachShadow;

let frames: Map<number, FrameRequestCallback>;
let nextFrameId = 1;

function flushFrame(): void {
  const pending = [...frames.values()];
  frames.clear();
  for (const cb of pending) cb(0);
}

type Rect = { left: number; top: number; width: number; height: number };

/** A host element whose bounding rectangle the test controls. */
function hostTarget(rect: Rect): HTMLDivElement & { rect: Rect } {
  const node = document.body.appendChild(document.createElement("div")) as HTMLDivElement & {
    rect: Rect;
  };
  node.rect = rect;
  node.getBoundingClientRect = () =>
    ({
      ...node.rect,
      x: node.rect.left,
      y: node.rect.top,
      right: node.rect.left + node.rect.width,
      bottom: node.rect.top + node.rect.height,
      toJSON: () => ({}),
    }) as DOMRect;
  return node;
}

function anchor(relativeX: number, relativeY: number): Anchor {
  return {
    version: 1,
    tagName: "div",
    selector: "div",
    stableAttributes: {},
    ariaLabel: null,
    textExcerpt: null,
    relativeX,
    relativeY,
    viewportWidth: 1280,
    viewportHeight: 800,
  };
}

function feedback(id: string, title: string, status: Status = "Open"): FeedbackDTO {
  return {
    id,
    projectId: "p",
    pageId: "page",
    canonicalUrl: "https://example.test/",
    authorId: "u",
    authorName: "U",
    title,
    body: "Body",
    category: "Other",
    status,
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

function item(
  fb: FeedbackDTO,
  pinNumber: number,
  target: Element | null,
  a: Anchor | null = anchor(0.5, 0.5),
): FeedbackStoreItem<Element> {
  return { feedback: fb, anchor: a, pinNumber, target };
}

function pinButtons(ui: UiRoot): HTMLButtonElement[] {
  return Array.from(ui.shadow.querySelectorAll<HTMLButtonElement>(`.${PIN_CLASS}`));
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
});

afterEach(() => {
  window.requestAnimationFrame = originalRaf;
  window.cancelAnimationFrame = originalCaf;
  vi.restoreAllMocks();
  for (const r of document.querySelectorAll("pinpoint-root")) r.remove();
  document.body.replaceChildren();
});

describe("pinPosition and pinLabel", () => {
  it("places the Pin at the Anchor fractions of the rectangle", () => {
    expect(pinPosition({ left: 10, top: 20, width: 200, height: 100 }, anchor(0.25, 0.5))).toEqual({
      x: 60,
      y: 70,
    });
    expect(pinPosition({ left: 5, top: 7, width: 0, height: 0 }, anchor(1, 0))).toEqual({
      x: 5,
      y: 7,
    });
  });

  it("names the number, title and Status", () => {
    expect(pinLabel(3, "Broken link", IN_PROGRESS, "Urgent")).toBe(
      `Pin 3: Broken link, ${IN_PROGRESS}, Priority Urgent`,
    );
  });
});

describe("PinRenderer", () => {
  let ui: UiRoot;
  let openThread: ReturnType<typeof vi.fn<(id: string) => void>>;
  let pins: PinRenderer;

  beforeEach(() => {
    ui = createUiRoot(document);
    openThread = vi.fn<(id: string) => void>();
    pins = createPinRenderer({ ui, panel: { openThread } });
  });

  afterEach(() => {
    pins.destroy();
    ui.remove();
  });

  it("renders one button per located Feedback and none for Unlocated_Feedback", () => {
    const a = hostTarget({ left: 100, top: 50, width: 40, height: 20 });
    pins.render([
      item(feedback("a", "First"), 1, a, anchor(0.5, 0.5)),
      item(feedback("b", "Unlocated"), 2, null),
      item(feedback("c", "Bad anchor"), 3, a, null),
    ]);
    const buttons = pinButtons(ui);
    expect(buttons).toHaveLength(1);
    const pin = buttons[0]!;
    expect(pin.tagName).toBe("BUTTON");
    expect(pin.type).toBe("button");
    expect(pin.tabIndex).toBe(0);
    expect(pin.getAttribute("aria-label")).toBe("Pin 1: First, Open, Priority None");
    expect(pin.textContent).toBe("1");
    // Not inside an aria-hidden ancestor, so assistive technology can reach it.
    expect(pin.closest("[aria-hidden='true']")).toBeNull();

    flushFrame();
    expect(pin.style.transform).toBe("translate(120px, 60px) translate(-50%, -50%)");
  });

  it("renders titles as text, never as markup", () => {
    const a = hostTarget({ left: 0, top: 0, width: 10, height: 10 });
    pins.render([item(feedback("a", "<img src=x onerror=alert(1)>"), 1, a)]);
    expect(ui.shadow.querySelector("img")).toBeNull();
    expect(pinButtons(ui)[0]!.getAttribute("aria-label")).toContain("<img");
  });

  it("re-measures in one frame on scroll, resize and when the element moves", () => {
    const a = hostTarget({ left: 0, top: 0, width: 100, height: 100 });
    pins.render([item(feedback("a", "A"), 1, a, anchor(0.1, 0.2))]);
    flushFrame();
    const pin = pinButtons(ui)[0]!;
    expect(pin.style.transform).toBe("translate(10px, 20px) translate(-50%, -50%)");

    a.rect = { left: 0, top: -300, width: 100, height: 100 };
    window.dispatchEvent(new Event("scroll"));
    // A nested scroll container: scroll does not bubble, capture on the window still sees it.
    a.dispatchEvent(new Event("scroll"));
    window.dispatchEvent(new Event("resize"));
    expect(frames.size).toBe(1);
    flushFrame();
    expect(pin.style.transform).toBe("translate(10px, -280px) translate(-50%, -50%)");
  });

  it("shows Resolved Pins with a different style and a check glyph, updated in place", () => {
    const a = hostTarget({ left: 0, top: 0, width: 100, height: 100 });
    // The store hands out the same Anchor object on every render.
    const at = anchor(0.5, 0.5);
    pins.render([item(feedback("a", "A", "Open"), 4, a, at)]);
    flushFrame();
    const pin = pinButtons(ui)[0]!;
    const transform = pin.style.transform;
    expect(pin.classList.contains(PIN_RESOLVED_CLASS)).toBe(false);

    pins.render([item(feedback("a", "A", "Resolved"), 4, a, at)]);
    expect(pinButtons(ui)).toEqual([pin]);
    expect(pin.classList.contains(PIN_RESOLVED_CLASS)).toBe(true);
    expect(pin.getAttribute("data-status")).toBe("Resolved");
    expect(pin.getAttribute("aria-label")).toBe("Pin 4: A, Resolved, Priority None");
    expect(pin.textContent).toBe(`4${PIN_CHECK_GLYPH}`);
    expect(pin.style.transform).toBe(transform);
    expect(frames.size).toBe(0);

    pins.render([item(feedback("a", "A", IN_PROGRESS), 4, a, at)]);
    expect(pin.classList.contains(PIN_RESOLVED_CLASS)).toBe(false);
    expect(pin.textContent).toBe("4");
    expect(pin.getAttribute("aria-label")).toBe(`Pin 4: A, ${IN_PROGRESS}, Priority None`);
  });

  it("opens the thread on click, Enter and Space, once per activation", () => {
    const a = hostTarget({ left: 0, top: 0, width: 10, height: 10 });
    pins.render([item(feedback("fb-1", "A"), 1, a)]);
    const pin = pinButtons(ui)[0]!;
    pin.click();
    expect(key(pin, "Enter").defaultPrevented).toBe(true);
    expect(key(pin, " ").defaultPrevented).toBe(true);
    key(pin, "a");
    expect(openThread.mock.calls).toEqual([["fb-1"], ["fb-1"], ["fb-1"]]);
  });

  it("removes Pins whose Feedback is no longer located", () => {
    const a = hostTarget({ left: 0, top: 0, width: 10, height: 10 });
    pins.render([item(feedback("a", "A"), 1, a), item(feedback("b", "B"), 2, a)]);
    expect(pinButtons(ui)).toHaveLength(2);
    pins.render([item(feedback("a", "A"), 1, null), item(feedback("b", "B"), 2, a)]);
    expect(pinButtons(ui).map((b) => b.getAttribute("aria-label"))).toEqual([
      "Pin 2: B, Open, Priority None",
    ]);
  });

  it("adds window listeners only while Pins exist and removes everything on destroy", () => {
    const add = vi.spyOn(window, "addEventListener");
    const a = hostTarget({ left: 0, top: 0, width: 10, height: 10 });
    pins.render([]);
    expect(add).not.toHaveBeenCalled();
    pins.render([item(feedback("a", "A"), 1, a)]);
    const signals = add.mock.calls.map((c) => (c[2] as AddEventListenerOptions).signal!);
    expect(add.mock.calls.map((c) => c[0]).sort()).toEqual(["resize", "scroll"]);
    expect(add.mock.calls.every((c) => (c[2] as AddEventListenerOptions).capture)).toBe(true);
    pins.render([]);
    expect(signals.every((s) => s.aborted)).toBe(true);

    pins.render([item(feedback("a", "A"), 1, a)]);
    pins.destroy();
    expect(add.mock.calls.every((c) => (c[2] as AddEventListenerOptions).signal!.aborted)).toBe(
      true,
    );
    expect(pinButtons(ui)).toHaveLength(0);
    expect(frames.size).toBe(0);
  });
});

describe("Pins through initAnnotation", () => {
  it("renders loaded Feedback and stays clickable while Review_Mode is on", async () => {
    let shadow: ShadowRoot | undefined;
    vi.spyOn(Element.prototype, "attachShadow").mockImplementation(function (
      this: Element,
      init: ShadowRootInit,
    ) {
      shadow = originalAttachShadow.call(this, init);
      return shadow;
    });
    const target = hostTarget({ left: 0, top: 0, width: 10, height: 10 });
    target.id = "buy";
    const hosts = testHosts();
    const fb = {
      ...feedback("fb-1", "Buy"),
      anchor: { ...anchor(0.5, 0.5), stableAttributes: { id: "buy" } },
    };
    hosts.api.listPageFeedback = () => Promise.resolve({ ok: true, data: [fb] });
    const opened: string[] = [];
    hosts.panel.openThread = (id) => void opened.push(id);
    const handle = initAnnotation({ projectId: PROJECT_ID, ...hosts, document });
    try {
      handle.setPageUrl("https://example.test/");
      await vi.waitFor(() => expect(shadow!.querySelector(`.${PIN_CLASS}`)).not.toBeNull());
      handle.enable();
      const pin = shadow!.querySelector<HTMLButtonElement>(`.${PIN_CLASS}`)!;
      const click = new MouseEvent("click", { bubbles: true, composed: true, cancelable: true });
      pin.dispatchEvent(click);
      expect(click.defaultPrevented).toBe(false);
      expect(opened).toEqual(["fb-1"]);
    } finally {
      handle.destroy();
    }
    expect(shadow!.querySelector(`.${PIN_CLASS}`)).toBeNull();
  });
});
