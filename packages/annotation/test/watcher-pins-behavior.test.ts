// ResolveWatcher throttling, retry stop after resolution and Pin semantics (Req 15.9, 15.10,
// 18.4, 18.5, 18.6, 18.7, 18.9). Basic watcher and PinRenderer cases are in
// resolve-watcher.test.ts and pin-renderer.test.ts; this file covers what those leave out.
import { STATUSES, type Anchor, type FeedbackDTO, type Status } from "@pinpoint/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initAnnotation } from "../src";
import { isUnlocated, resolveAnchor } from "../src/anchor-resolver";
import { createFeedbackStore, type FeedbackStoreItem } from "../src/feedback-store";
import { createPinRenderer, PIN_CHECK_GLYPH } from "../src/pin-renderer";
import { createResolveWatcher, RESOLVE_THROTTLE_MS } from "../src/resolve-watcher";
import { BASE_STYLES, PIN_CHECK_CLASS, PIN_CLASS, PIN_RESOLVED_CLASS } from "../src/styles";
import { createUiRoot, isInsideUiRoot } from "../src/ui-root";
import { testHosts } from "./helpers/hosts";

const IN_PROGRESS = STATUSES[1];

const PROJECT_ID = "6f1c1d3e-2a4b-4c5d-8e9f-0a1b2c3d4e5f";
const PAGE_URL = "https://example.test/";
const flushMutations = () => Promise.resolve();

function anchorFor(id: string): Anchor {
  return {
    version: 1,
    tagName: "button",
    selector: `#${id}`,
    stableAttributes: { id },
    ariaLabel: null,
    textExcerpt: null,
    relativeX: 0.5,
    relativeY: 0.5,
    viewportWidth: 1280,
    viewportHeight: 800,
  };
}

function feedback(
  id: string,
  title: string,
  createdAt: string,
  status: Status = "Open",
  anchor: unknown = anchorFor(id),
): FeedbackDTO {
  return {
    id,
    projectId: PROJECT_ID,
    pageId: "page",
    canonicalUrl: PAGE_URL,
    authorId: "u",
    authorName: "U",
    title,
    body: "Body",
    category: "Other",
    status,
    anchor,
    createdAt,
    resolvedAt: null,
    priority: "None",
    environment: null,
    // Day of the month of `createdAt`: 1, 2, ... in creation order.
    pinNumber: Number(createdAt.slice(8, 10)),
    contentVersion: 1,
    editedAt: null,
  };
}

function addButton(id: string): HTMLButtonElement {
  const button = document.createElement("button");
  button.id = id;
  return document.body.appendChild(button);
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.documentElement.querySelectorAll("pinpoint-root").forEach((r) => r.remove());
  document.body.replaceChildren();
});

describe("ResolveWatcher throttle", () => {
  it("keeps passes at least 250 ms apart under a continuous stream of host changes", async () => {
    vi.useFakeTimers();
    const ui = createUiRoot(document);
    const passTimes: number[] = [];
    const watcher = createResolveWatcher({
      doc: document,
      isExcluded: (node) => isInsideUiRoot(ui, node),
      pass: () => void passTimes.push(Date.now()),
    });
    const start = Date.now();
    const text = document.body.appendChild(document.createTextNode("a"));
    await flushMutations();

    // A change every 37 ms for 2 s, mixing text, attribute and child list changes.
    for (let i = 0; i < 54; i++) {
      if (i % 3 === 0) text.data = `t${i}`;
      else if (i % 3 === 1) document.body.setAttribute("data-i", String(i));
      else document.body.appendChild(document.createElement("span"));
      await flushMutations();
      vi.advanceTimersByTime(37);
    }
    const elapsed = Date.now() - start;
    for (let i = 1; i < passTimes.length; i++) {
      expect(passTimes[i]! - passTimes[i - 1]!).toBeGreaterThanOrEqual(RESOLVE_THROTTLE_MS);
    }
    expect(passTimes.length).toBeGreaterThan(1);
    expect(passTimes.length).toBeLessThanOrEqual(Math.floor(elapsed / RESOLVE_THROTTLE_MS) + 1);

    // Once the changes stop, at most one trailing pass runs and then the watcher goes idle.
    const settled = passTimes.length;
    vi.advanceTimersByTime(RESOLVE_THROTTLE_MS * 4);
    expect(passTimes.length - settled).toBeLessThanOrEqual(1);
    expect(vi.getTimerCount()).toBe(0);
    watcher.destroy();
    ui.remove();
  });

  it("ignores text changes inside the UiRoot", async () => {
    vi.useFakeTimers();
    const ui = createUiRoot(document);
    const text = ui.overlay.appendChild(document.createTextNode("a"));
    await flushMutations();
    let passes = 0;
    const watcher = createResolveWatcher({
      doc: document,
      isExcluded: (node) => isInsideUiRoot(ui, node),
      pass: () => void passes++,
    });
    text.data = "b";
    await flushMutations();
    vi.advanceTimersByTime(RESOLVE_THROTTLE_MS);
    expect(passes).toBe(0);
    watcher.destroy();
    ui.remove();
  });
});

describe("retries through the store", () => {
  it("retries an unlocated Feedback on every pass and stops once it resolves", async () => {
    const calls = new Map<string, number>();
    const store = createFeedbackStore<Element>({
      api: {
        listPageFeedback: () =>
          Promise.resolve({
            ok: true,
            data: [
              feedback("late", "Late", "2026-01-01T00:00:00.000Z"),
              feedback("never", "Never", "2026-01-02T00:00:00.000Z"),
            ],
          }),
      },
      resolve: (anchor) => {
        const key = anchor.selector;
        calls.set(key, (calls.get(key) ?? 0) + 1);
        const found = resolveAnchor(anchor, document);
        return isUnlocated(found) ? null : found;
      },
    });
    store.setPageUrl(PAGE_URL);
    await vi.waitFor(() => expect(store.loadState.kind).toBe("loaded"));
    expect(calls).toEqual(
      new Map([
        ["#late", 1],
        ["#never", 1],
      ]),
    );

    vi.useFakeTimers();
    const watcher = createResolveWatcher({
      doc: document,
      isExcluded: () => false,
      pass: () => void store.reresolve((t) => !t.isConnected),
    });

    document.body.appendChild(document.createElement("p"));
    await flushMutations();
    expect(calls.get("#late")).toBe(2);

    const late = addButton("late");
    await flushMutations();
    vi.advanceTimersByTime(RESOLVE_THROTTLE_MS);
    expect(store.located.get("late")).toBe(late);
    const afterResolve = calls.get("#late");
    const neverBefore = calls.get("#never")!;

    for (let i = 0; i < 3; i++) {
      document.body.appendChild(document.createElement("p"));
      await flushMutations();
      vi.advanceTimersByTime(RESOLVE_THROTTLE_MS);
    }
    // The resolved Feedback is not resolved again; the still-unlocated one keeps retrying.
    expect(calls.get("#late")).toBe(afterResolve);
    expect(calls.get("#never")!).toBeGreaterThan(neverBefore);
    expect(store.located.get("late")).toBe(late);
    expect(store.items().map((i) => i.pinNumber)).toEqual([1, 2]);

    watcher.destroy();
    store.destroy();
  });
});

describe("Pins through initAnnotation with fake timers", () => {
  it("renders a late Pin with its existing number and keeps numbers across removal", async () => {
    vi.useFakeTimers();
    let shadow: ShadowRoot | undefined;
    const originalAttachShadow = Element.prototype.attachShadow;
    vi.spyOn(Element.prototype, "attachShadow").mockImplementation(function (
      this: Element,
      init: ShadowRootInit,
    ) {
      shadow = originalAttachShadow.call(this, init);
      return shadow;
    });
    const second = addButton("second");
    const hosts = testHosts();
    hosts.api.listPageFeedback = () =>
      Promise.resolve({
        ok: true,
        data: [
          feedback("second", "Second", "2026-01-02T00:00:00.000Z"),
          feedback("first", "First", "2026-01-01T00:00:00.000Z"),
        ],
      });
    const handle = initAnnotation({ projectId: PROJECT_ID, ...hosts, document });
    const labels = () =>
      Array.from(shadow!.querySelectorAll(`.${PIN_CLASS}`)).map((b) =>
        b.getAttribute("aria-label"),
      );
    try {
      handle.setPageUrl(PAGE_URL);
      await vi.advanceTimersByTimeAsync(0);
      expect(labels()).toEqual(["Pin 2: Second, Open, Priority None"]);
      const secondPin = shadow!.querySelector(`.${PIN_CLASS}`);

      // The leading pass runs on the first change, with no timer wait (Req 15.10, 18.8).
      addButton("first");
      await flushMutations();
      expect(labels().sort()).toEqual([
        "Pin 1: First, Open, Priority None",
        "Pin 2: Second, Open, Priority None",
      ]);
      expect(shadow!.querySelector(`[data-feedback-id="second"]`)).toBe(secondPin);

      // A removal inside the throttle interval is handled by the trailing pass (Req 18.4).
      await vi.advanceTimersByTimeAsync(RESOLVE_THROTTLE_MS);
      second.remove();
      await flushMutations();
      expect(labels().sort()).toEqual(["Pin 1: First, Open, Priority None"]);

      await vi.advanceTimersByTimeAsync(RESOLVE_THROTTLE_MS);
      document.body.appendChild(second);
      await flushMutations();
      expect(labels().sort()).toEqual([
        "Pin 1: First, Open, Priority None",
        "Pin 2: Second, Open, Priority None",
      ]);
    } finally {
      handle.destroy();
    }
  });
});

describe("Pin semantics", () => {
  function setup(status: Status = "Open") {
    const ui = createUiRoot(document);
    const openThread = vi.fn<(id: string) => void>();
    const pins = createPinRenderer({ ui, panel: { openThread } });
    const target = addButton("t");
    const item = (s: Status): FeedbackStoreItem<Element> => ({
      feedback: feedback("fb", "Title", "2026-01-01T00:00:00.000Z", s),
      anchor: anchorFor("t"),
      pinNumber: 7,
      target,
    });
    pins.render([item(status)]);
    const pin = ui.shadow.querySelector<HTMLButtonElement>(`.${PIN_CLASS}`)!;
    return { ui, pins, pin, openThread, item };
  }

  function key(target: EventTarget, type: "keydown" | "keyup", init: KeyboardEventInit) {
    const event = new KeyboardEvent(type, {
      bubbles: true,
      composed: true,
      cancelable: true,
      ...init,
    });
    target.dispatchEvent(event);
    return event;
  }

  it("is a focusable, enabled button with the number, title and Status in its label", () => {
    const { ui, pins, pin } = setup(IN_PROGRESS);
    expect(pin).toBeInstanceOf(HTMLButtonElement);
    expect(pin.disabled).toBe(false);
    pin.focus();
    expect(ui.shadow.activeElement).toBe(pin);
    const label = pin.getAttribute("aria-label")!;
    expect(label).toContain("7");
    expect(label).toContain("Title");
    expect(label).toContain(IN_PROGRESS);
    pins.destroy();
    ui.remove();
  });

  it("ignores auto-repeat and IME composition keys and suppresses the native Space click", () => {
    const { ui, pins, pin, openThread } = setup();
    key(pin, "keydown", { key: "Enter", repeat: true });
    key(pin, "keydown", { key: " ", isComposing: true });
    expect(openThread).not.toHaveBeenCalled();
    expect(key(pin, "keyup", { key: " " }).defaultPrevented).toBe(true);
    expect(key(pin, "keyup", { key: "Enter" }).defaultPrevented).toBe(false);
    key(pin, "keydown", { key: " " });
    expect(openThread.mock.calls).toEqual([["fb"]]);
    pins.destroy();
    ui.remove();
  });

  it("gives Resolved Pins their own fill color and an aria-hidden check glyph", () => {
    const background = (selector: string) => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const match = new RegExp(`${escaped}\\s*\\{[^}]*background:\\s*([^;]+);`).exec(BASE_STYLES);
      return match?.[1]?.trim();
    };
    const open = background(`.${PIN_CLASS} `);
    const inProgress = background(`.${PIN_CLASS}[data-status="${IN_PROGRESS}"]`);
    const resolved = background(`.${PIN_CLASS}.${PIN_RESOLVED_CLASS}`);
    expect(open).toBeDefined();
    expect(inProgress).toBeDefined();
    expect(resolved).toBeDefined();
    expect(new Set([open, inProgress, resolved]).size).toBe(3);

    const { ui, pins, pin } = setup("Resolved");
    const check = pin.querySelector(`.${PIN_CHECK_CLASS}`)!;
    expect(check.textContent).toBe(PIN_CHECK_GLYPH);
    expect(check.getAttribute("aria-hidden")).toBe("true");
    pins.destroy();
    ui.remove();
  });

  it("updates a Status change in place, keeping the button, number and focus", () => {
    const { ui, pins, pin, item } = setup("Open");
    pin.focus();
    pins.render([item("Resolved")]);
    expect(ui.shadow.querySelectorAll(`.${PIN_CLASS}`)).toHaveLength(1);
    expect(ui.shadow.querySelector(`.${PIN_CLASS}`)).toBe(pin);
    expect(ui.shadow.activeElement).toBe(pin);
    expect(pin.getAttribute("aria-label")).toBe("Pin 7: Title, Resolved, Priority None");
    expect(pin.classList.contains(PIN_RESOLVED_CLASS)).toBe(true);
    pins.render([item("Open")]);
    expect(pin.querySelector(`.${PIN_CHECK_CLASS}`)).toBeNull();
    expect(pin.getAttribute("aria-label")).toBe("Pin 7: Title, Open, Priority None");
    pins.destroy();
    ui.remove();
  });
});
