// Feature: pinpoint-mvp, Property 19: Interception follows Review_Mode state
// **Validates: Requirements 11.1, 12.1, 12.3, 12.4, 12.5, 12.7**
//
// Model-based test over random host DOM trees. The controller and interceptor are wired exactly
// as in init.ts, with a recording onSelect in place of init's no-op.
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createClickInterceptor } from "../src/click-interceptor";
import { createReviewModeController, INTERCEPTED_EVENTS } from "../src/review-mode";
import { createUiRoot } from "../src/ui-root";
import { domTreeArb, mountDomTree } from "./arbitraries/dom";

type EventType = (typeof INTERCEPTED_EVENTS)[number];

type Op =
  | { kind: "enable" }
  | { kind: "disable" }
  | { kind: "event"; type: EventType; target: number; button: number; x: number; y: number };

const opArb: fc.Arbitrary<Op> = fc.oneof(
  { weight: 2, arbitrary: fc.constant<Op>({ kind: "enable" }) },
  { weight: 1, arbitrary: fc.constant<Op>({ kind: "disable" }) },
  {
    weight: 5,
    arbitrary: fc.record({
      kind: fc.constant("event" as const),
      type: fc.constantFrom(...INTERCEPTED_EVENTS),
      target: fc.nat(),
      button: fc.oneof({ weight: 3, arbitrary: fc.constant(0) }, fc.constantFrom(1, 2)),
      x: fc.integer({ min: 0, max: 2000 }),
      y: fc.integer({ min: 0, max: 2000 }),
    }),
  },
);

/** Host listener placements: an element index and whether to listen in the capture phase. */
const placementArb = fc.array(fc.record({ element: fc.nat(), capture: fc.boolean() }), {
  minLength: 1,
  maxLength: 12,
});

interface Tracked {
  type: string;
  listener: EventListenerOrEventListenerObject | null;
  capture: boolean;
  signal: AbortSignal | undefined;
  removed: boolean;
}

/** Records listeners added to the document, its root element and the window. */
function trackListeners(watched: readonly EventTarget[]) {
  const added: (Tracked & { target: EventTarget })[] = [];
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
    live: () => added.filter((l) => !l.removed && l.signal?.aborted !== true).length,
  };
}

function makeEvent(type: EventType, init: MouseEventInit): MouseEvent {
  const Ctor =
    type.startsWith("pointer") && typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
  return new Ctor(type, { bubbles: true, cancelable: true, composed: true, ...init });
}

beforeEach(() => {
  // jsdom's selector engine (nwsapi) adds its own document listeners on first use; trigger
  // that before tracking so only Pinpoint's listeners are counted.
  document.querySelectorAll("*");
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("Property 19: Interception follows Review_Mode state", () => {
  it("host listeners run iff off; each primary click selects exactly once iff on", () => {
    fc.assert(
      fc.property(
        domTreeArb,
        placementArb,
        fc.array(opArb, { maxLength: 30 }),
        (tree, placements, ops) => {
          const elements = mountDomTree(document, tree);
          const ui = createUiRoot(document);
          const listeners = trackListeners([document, document.documentElement, window]);
          const selections: [Element, number, number][] = [];
          const interceptor = createClickInterceptor({
            ui,
            onSelect: (el, x, y) => selections.push([el, x, y]),
          });
          const rm = createReviewModeController({
            ui,
            hooks: { onPointerEvent: interceptor.onPointerEvent, onKeydown: interceptor.onKeydown },
          });

          // Host listeners on random elements, in random phases, for all five event types.
          const calls = new Map<number, number>();
          const hosts = placements.map((p, id) => {
            const el = elements[p.element % elements.length]!;
            for (const type of INTERCEPTED_EVENTS) {
              el.addEventListener(type, () => calls.set(id, (calls.get(id) ?? 0) + 1), p.capture);
            }
            return el;
          });

          let on = false;
          let onCount: number | null = null;
          try {
            expect(listeners.live()).toBe(0);
            for (const op of ops) {
              if (op.kind === "enable") {
                rm.enable();
                on = true;
              } else if (op.kind === "disable") {
                rm.disable();
                on = false;
              } else {
                const target = elements[op.target % elements.length]!;
                const event = makeEvent(op.type, {
                  button: op.button,
                  clientX: op.x,
                  clientY: op.y,
                });
                calls.clear();
                const selectedBefore = selections.length;
                target.dispatchEvent(event);

                // Each host listener on the target or one of its ancestors runs exactly once
                // when off, and none runs when on.
                hosts.forEach((el, id) => {
                  const expected = !on && el.contains(target) ? 1 : 0;
                  expect(calls.get(id) ?? 0, `listener ${id} for ${op.type}`).toBe(expected);
                });
                expect(event.defaultPrevented).toBe(on);

                const primaryClick = op.type === "click" && op.button === 0;
                const expectedSelections = on && primaryClick ? 1 : 0;
                expect(selections.length - selectedBefore).toBe(expectedSelections);
                if (expectedSelections === 1) {
                  const [el, x, y] = selections[selections.length - 1]!;
                  expect(el).toBe(target);
                  expect([x, y]).toEqual([op.x, op.y]);
                }
              }

              expect(rm.state.kind).toBe(on ? "select" : "off");
              const live = listeners.live();
              if (on) {
                expect(live).toBeGreaterThan(0);
                onCount ??= live;
                expect(live).toBe(onCount);
              } else {
                expect(live).toBe(0);
              }
            }
          } finally {
            rm.destroy();
            ui.remove();
            vi.restoreAllMocks();
            document.body.replaceChildren();
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
