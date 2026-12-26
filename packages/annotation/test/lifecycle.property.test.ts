// Feature: pinpoint-mvp, Property 20: Handle lifecycle is idempotent and destroy is complete
// **Validates: Requirements 32.5, 32.7, 32.8**
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initAnnotation } from "../src";
import { UI_ROOT_TAG } from "../src/ui-root";
import { testHosts } from "./helpers/hosts";

const PROJECT_ID = "6f1c1d3e-2a4b-4c5d-8e9f-0a1b2c3d4e5f";
const PAGE_EVENTS = ["pointerdown", "mousedown", "pointerup", "mouseup", "click"] as const;

type Op =
  | { kind: "enable" }
  | { kind: "disable" }
  | { kind: "destroy" }
  | { kind: "setPageUrl"; url: string };

const opArb: fc.Arbitrary<Op> = fc.oneof(
  { weight: 3, arbitrary: fc.constant<Op>({ kind: "enable" }) },
  { weight: 3, arbitrary: fc.constant<Op>({ kind: "disable" }) },
  { weight: 1, arbitrary: fc.constant<Op>({ kind: "destroy" }) },
  {
    weight: 2,
    arbitrary: fc
      .oneof(fc.webUrl(), fc.string({ maxLength: 20 }))
      .map((url): Op => ({ kind: "setPageUrl", url })),
  },
);

interface TrackedListener {
  target: EventTarget;
  type: string;
  listener: EventListenerOrEventListenerObject | null;
  capture: boolean;
  signal: AbortSignal | undefined;
  removed: boolean;
}

/** Records listeners added to the document, its root element and the window by Pinpoint. */
function trackListeners(watched: readonly EventTarget[]) {
  const added: TrackedListener[] = [];
  const proto = EventTarget.prototype;
  const realAdd = proto.addEventListener;
  const realRemove = proto.removeEventListener;
  const captureOf = (o: boolean | EventListenerOptions | undefined) =>
    typeof o === "boolean" ? o : o?.capture === true;
  vi.spyOn(proto, "addEventListener").mockImplementation(function (
    this: EventTarget,
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ) {
    if (watched.includes(this)) {
      const signal = typeof options === "object" ? options.signal : undefined;
      added.push({
        target: this,
        type,
        listener,
        capture: captureOf(options),
        signal,
        removed: false,
      });
    }
    realAdd.call(this, type, listener, options);
  });
  vi.spyOn(proto, "removeEventListener").mockImplementation(function (
    this: EventTarget,
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | EventListenerOptions,
  ) {
    for (const l of added) {
      if (l.target === this && l.type === type && l.listener === listener) {
        if (l.capture === captureOf(options)) l.removed = true;
      }
    }
    realRemove.call(this, type, listener, options);
  });
  return {
    get addCount() {
      return added.length;
    },
    live: () => added.filter((l) => !l.removed && l.signal?.aborted !== true).length,
  };
}

/** Counts MutationObservers that are observing and not yet disconnected. */
function trackObservers() {
  const active = new Set<MutationObserver>();
  const proto = MutationObserver.prototype;
  const realObserve = proto.observe;
  const realDisconnect = proto.disconnect;
  vi.spyOn(proto, "observe").mockImplementation(function (
    this: MutationObserver,
    target: Node,
    options?: MutationObserverInit,
  ) {
    active.add(this);
    realObserve.call(this, target, options);
  });
  vi.spyOn(proto, "disconnect").mockImplementation(function (this: MutationObserver) {
    active.delete(this);
    realDisconnect.call(this);
  });
  return { live: () => active.size };
}

function roots(): Element[] {
  return Array.from(document.querySelectorAll(UI_ROOT_TAG));
}

function pinpointElementsInLightDom(): number {
  return Array.from(document.querySelectorAll("*")).filter((e) =>
    e.tagName.toLowerCase().startsWith("pinpoint"),
  ).length;
}

let button: HTMLButtonElement;
let received: string[];

beforeEach(() => {
  // jsdom's selector engine (nwsapi) adds its own document listeners on first use; trigger
  // that before tracking so only Pinpoint's listeners are counted.
  document.querySelectorAll("*");
  button = document.body.appendChild(document.createElement("button"));
  received = [];
  for (const type of [...PAGE_EVENTS, "keydown"]) {
    button.addEventListener(type, (e) => received.push(e.type));
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const r of roots()) r.remove();
  document.body.replaceChildren();
});

describe("Property 20: Handle lifecycle is idempotent and destroy is complete", () => {
  it("matches the on/off/destroyed model and leaves nothing behind after destroy", () => {
    fc.assert(
      fc.property(fc.array(opArb, { maxLength: 25 }), (ops) => {
        const listeners = trackListeners([document, document.documentElement, window]);
        const observers = trackObservers();
        const handle = initAnnotation({ projectId: PROJECT_ID, ...testHosts() });
        let model: "off" | "on" | "destroyed" = "off";
        let onListenerCount: number | null = null;
        try {
          expect(roots()).toHaveLength(1);
          for (const op of ops) {
            const addsBefore = listeners.addCount;
            if (op.kind === "setPageUrl") expect(() => handle.setPageUrl(op.url)).not.toThrow();
            else expect(() => handle[op.kind]()).not.toThrow();

            const wasOn = model === "on";
            if (model !== "destroyed") {
              if (op.kind === "enable") model = "on";
              else if (op.kind === "disable") model = "off";
              else if (op.kind === "destroy") model = "destroyed";
            }

            // Idempotence: enable while on, any call while off/destroyed that keeps the
            // state, and setPageUrl never register new listeners.
            if ((op.kind === "enable" && wasOn) || model !== "on") {
              expect(listeners.addCount).toBe(addsBefore);
            }

            if (model === "on") {
              const live = listeners.live();
              expect(live).toBeGreaterThan(0);
              onListenerCount ??= live;
              expect(live).toBe(onListenerCount);
              expect(roots()).toHaveLength(1);
            } else if (model === "off") {
              expect(listeners.live()).toBe(0);
              expect(roots()).toHaveLength(1);
            } else {
              expect(listeners.live()).toBe(0);
              expect(observers.live()).toBe(0);
              expect(roots()).toHaveLength(0);
              expect(pinpointElementsInLightDom()).toBe(0);
            }
          }

          // Finish with destroy and check it is complete.
          expect(() => handle.destroy()).not.toThrow();
          expect(() => {
            handle.enable();
            handle.disable();
            handle.setPageUrl("https://example.test/after");
            handle.destroy();
          }).not.toThrow();
          expect(listeners.live()).toBe(0);
          expect(observers.live()).toBe(0);
          expect(roots()).toHaveLength(0);
          expect(pinpointElementsInLightDom()).toBe(0);

          received = [];
          for (const type of PAGE_EVENTS) {
            button.dispatchEvent(
              new MouseEvent(type, { bubbles: true, cancelable: true, composed: true }),
            );
          }
          button.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
          expect(received).toEqual([...PAGE_EVENTS, "keydown"]);
        } finally {
          handle.destroy();
          vi.restoreAllMocks();
          for (const r of roots()) r.remove();
        }
      }),
      { numRuns: 100 },
    );
  });
});
