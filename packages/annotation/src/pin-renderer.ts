// PinRenderer: one numbered `<button>` per located Feedback in a fixed layer inside the UiRoot
// (Req 18.1, 18.6, 18.10). The layer has `pointer-events: none` and only the Pins opt back in,
// so clicks elsewhere reach the host page. Geometry is read and written in the PositionLoop's
// animation frame (Req 18.3). Re-rendering updates existing buttons in place, so a Status change
// keeps the Pin number and position (Req 18.9).
import type { Anchor, FeedbackDTO, Priority, Status } from "@pinpoint/shared";
import { el } from "./dom";
import type { FeedbackStoreItem } from "./feedback-store";
import type { PanelHost } from "./hosts";
import { createPositionLoop } from "./position-loop";
import {
  INTERACTIVE_CLASS,
  OVERLAY_CLASS,
  PIN_CHECK_CLASS,
  PIN_ACTIVE_CLASS,
  PIN_CLASS,
  PIN_LAYER_CLASS,
  PIN_RESOLVED_CLASS,
} from "./styles";
import type { UiRoot } from "./ui-root";

export type PinRect = Pick<DOMRectReadOnly, "left" | "top" | "width" | "height">;
export type PinPoint = { readonly x: number; readonly y: number };

/** The Pin center in viewport coordinates for an element rectangle and Anchor fractions. Pure. */
export function pinPosition(
  rect: PinRect,
  anchor: Pick<Anchor, "relativeX" | "relativeY">,
): PinPoint {
  return {
    x: rect.left + anchor.relativeX * rect.width,
    y: rect.top + anchor.relativeY * rect.height,
  };
}

/** `aria-label` of a Pin: number, title, Status and Priority (MVP Req 18.6, Req 6.9). */
export function pinLabel(
  pinNumber: number,
  title: string,
  status: Status,
  priority: Priority,
): string {
  return `Pin ${pinNumber}: ${title}, ${status}, Priority ${priority}`;
}

/** The check-mark glyph shown on Resolved Pins as a non-color indicator (Req 18.7). */
export const PIN_CHECK_GLYPH = "\u2713";

export interface PinRendererOptions {
  ui: UiRoot;
  panel: Pick<PanelHost, "openThread">;
}

export interface PinRenderer {
  /** Syncs the Pins with the store items: adds, updates in place and removes buttons. */
  render(items: readonly FeedbackStoreItem<Element>[]): void;
  /** Re-measures every Pin in the next animation frame. */
  refresh(): void;
  /** Marks the Pin of `feedbackId` as active and every other Pin as not active (Req 25.4). */
  setActive(feedbackId: string | null): void;
  /** The id whose Pin is marked active, or null. */
  readonly activeId: string | null;
  /** Removes every Pin, listener and observer. Idempotent. */
  destroy(): void;
}

interface Pin {
  readonly id: string;
  readonly button: HTMLButtonElement;
  readonly number: HTMLSpanElement;
  check: HTMLSpanElement | null;
  target: Element;
  anchor: Anchor;
  /** Key of the last rendered content, so unchanged items do not touch the DOM. */
  key: string;
}

function contentKey(pinNumber: number, feedback: FeedbackDTO): string {
  return JSON.stringify([pinNumber, feedback.title, feedback.status, feedback.priority]);
}

export function createPinRenderer(options: PinRendererOptions): PinRenderer {
  const { ui, panel } = options;
  const doc = ui.doc;
  // A separate layer from the aria-hidden overlay, so the Pins stay in the accessibility tree.
  const layer = el(doc, "div", { className: `${OVERLAY_CLASS} ${PIN_LAYER_CLASS}` });
  ui.shadow.appendChild(layer);
  const pins = new Map<string, Pin>();
  const loop = createPositionLoop(doc.defaultView, measure);
  let destroyed = false;
  let activeId: string | null = null;

  function markActive(pin: Pin): void {
    const active = pin.id === activeId;
    pin.button.classList.toggle(PIN_ACTIVE_CLASS, active);
    if (active) pin.button.setAttribute("aria-current", "true");
    else pin.button.removeAttribute("aria-current");
  }

  function measure(): void {
    for (const pin of pins.values()) {
      if (!pin.target.isConnected) {
        pin.button.hidden = true;
        continue;
      }
      const { x, y } = pinPosition(pin.target.getBoundingClientRect(), pin.anchor);
      pin.button.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%)`;
      pin.button.hidden = false;
    }
  }

  function create(id: string, target: Element, anchor: Anchor): Pin {
    const number = el(doc, "span");
    const button = el(doc, "button", {
      className: `${PIN_CLASS} ${INTERACTIVE_CLASS}`,
      attrs: { type: "button", "data-feedback-id": id },
    });
    button.appendChild(number);
    const open = () => panel.openThread(id);
    button.addEventListener("click", open);
    // Keyboard activation is handled here, and the native key-to-click conversion is prevented
    // so a key press opens the thread exactly once (Req 18.5).
    button.addEventListener("keydown", (event) => {
      if (event.isComposing || event.repeat) return;
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      open();
    });
    button.addEventListener("keyup", (event) => {
      if (event.key === " ") event.preventDefault();
    });
    layer.appendChild(button);
    loop.observe(target);
    return { id, button, number, check: null, target, anchor, key: "" };
  }

  function update(pin: Pin, item: FeedbackStoreItem<Element>): void {
    const { feedback, pinNumber } = item;
    const key = contentKey(pinNumber, feedback);
    if (key === pin.key) return;
    pin.key = key;
    const resolved = feedback.status === "Resolved";
    pin.number.textContent = String(pinNumber);
    pin.button.setAttribute(
      "aria-label",
      pinLabel(pinNumber, feedback.title, feedback.status, feedback.priority),
    );
    pin.button.setAttribute("data-status", feedback.status);
    pin.button.classList.toggle(PIN_RESOLVED_CLASS, resolved);
    if (resolved && pin.check === null) {
      pin.check = el(doc, "span", {
        className: PIN_CHECK_CLASS,
        text: PIN_CHECK_GLYPH,
        attrs: { "aria-hidden": "true" },
      });
      pin.button.appendChild(pin.check);
    } else if (!resolved && pin.check !== null) {
      pin.check.remove();
      pin.check = null;
    }
  }

  function removePin(pin: Pin): void {
    loop.unobserve(pin.target);
    pin.button.remove();
    pins.delete(pin.id);
  }

  return {
    render(items) {
      if (destroyed) return;
      const seen = new Set<string>();
      let moved = false;
      for (const item of items) {
        const { target, anchor } = item;
        if (target === null || anchor === null) continue;
        const id = item.feedback.id;
        seen.add(id);
        let pin = pins.get(id);
        if (pin === undefined) {
          pin = create(id, target, anchor);
          pins.set(id, pin);
          markActive(pin);
          moved = true;
        } else if (pin.target !== target || pin.anchor !== anchor) {
          if (pin.target !== target) {
            loop.unobserve(pin.target);
            loop.observe(target);
          }
          pin.target = target;
          pin.anchor = anchor;
          moved = true;
        }
        update(pin, item);
      }
      for (const pin of [...pins.values()]) if (!seen.has(pin.id)) removePin(pin);
      if (moved) loop.schedule();
    },
    refresh() {
      if (!destroyed && pins.size > 0) loop.schedule();
    },
    setActive(feedbackId) {
      if (destroyed) return;
      activeId = feedbackId;
      for (const pin of pins.values()) markActive(pin);
    },
    get activeId() {
      return activeId;
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      loop.destroy();
      pins.clear();
      layer.remove();
    },
  };
}
