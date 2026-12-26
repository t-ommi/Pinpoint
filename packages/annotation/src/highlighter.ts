// Highlighter: one absolutely positioned outline inside the UiRoot's fixed overlay (Req 11.2 to
// 11.8). The overlay has `pointer-events: none` and sits outside document flow, so drawing the
// outline changes neither host element rectangles nor the document's scroll size (Req 11.3).
// All geometry reads and writes happen in a single scheduled animation frame.
import { el } from "./dom";
import { HIGHLIGHT_CLASS } from "./styles";
import type { UiRoot } from "./ui-root";

export interface Highlighter {
  /** The element currently outlined (or about to be, once the frame runs). */
  readonly target: Element | null;
  /** Outline `target` within one animation frame. */
  track(target: Element): void;
  /** Re-measure the current target within one animation frame (scroll, resize). */
  refresh(): void;
  /** Hide the outline now and forget the target. */
  hide(): void;
  /** Cancel any pending frame and remove the outline element. Idempotent. */
  destroy(): void;
}

/** `className` defaults to the Review_Mode outline; the panel selection uses its own class. */
export function createHighlighter(ui: UiRoot, className: string = HIGHLIGHT_CLASS): Highlighter {
  const view = ui.doc.defaultView;
  const box = el(ui.doc, "div", { className, attrs: { hidden: "" } });
  ui.overlay.appendChild(box);
  let target: Element | null = null;
  let frame: number | null = null;
  let destroyed = false;

  function hideBox(): void {
    if (!box.hasAttribute("hidden")) box.setAttribute("hidden", "");
  }

  function draw(): void {
    frame = null;
    if (destroyed) return;
    if (target === null || !target.isConnected) {
      target = null;
      hideBox();
      return;
    }
    const rect = target.getBoundingClientRect();
    box.style.transform = `translate(${rect.left}px, ${rect.top}px)`;
    box.style.width = `${rect.width}px`;
    box.style.height = `${rect.height}px`;
    box.removeAttribute("hidden");
  }

  function schedule(): void {
    if (destroyed || frame !== null) return;
    // A document without a window (e.g. createHTMLDocument) has no frames; draw immediately.
    if (view === null || typeof view.requestAnimationFrame !== "function") {
      draw();
      return;
    }
    frame = view.requestAnimationFrame(draw);
  }

  function cancel(): void {
    if (frame !== null && view !== null) view.cancelAnimationFrame(frame);
    frame = null;
  }

  return {
    get target() {
      return target;
    },
    track(next: Element) {
      if (destroyed) return;
      target = next;
      schedule();
    },
    refresh() {
      if (target !== null) schedule();
    },
    hide() {
      target = null;
      cancel();
      hideBox();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      target = null;
      cancel();
      box.remove();
    },
  };
}
