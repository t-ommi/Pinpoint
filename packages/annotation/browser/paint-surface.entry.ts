// Test page entry for paint-surface.spec.ts: the real UiRoot, ReviewModeController,
// ClickInterceptor, MarkupDraft and PaintSurface, wired the way the design describes, plus host
// page listeners registered after Pinpoint's. The spec reads the results through `ppCheck`.
import { createClickInterceptor } from "../src/click-interceptor";
import { createMarkupDraft, FLOW } from "../src/paint/markup-draft";
import { createPaintSurface } from "../src/paint/paint-surface";
import { createReviewModeController } from "../src/review-mode";
import { INTERACTIVE_CLASS } from "../src/styles";
import { createUiRoot } from "../src/ui-root";

const HOST_EVENTS = ["pointerdown", "pointermove", "pointerup", "mousedown", "mouseup", "click"];

const ui = createUiRoot(document);
const draft = createMarkupDraft((node) => node.getBoundingClientRect());
const surface = createPaintSurface({ ui, draft, brush: () => 24 });
const selected: string[] = [];
const interceptor = createClickInterceptor({
  ui,
  onSelect: (target) => selected.push(target.id || target.tagName),
});
const reviewMode = createReviewModeController({
  ui,
  hooks: {
    onPointerEvent: (event, ctx) => {
      if (!surface.onPointerEvent(event)) interceptor.onPointerEvent(event, ctx);
    },
    onPointerMove: (event) => void surface.onPointerMove(event),
  },
});
reviewMode.enable();
surface.mount("area");

// A toolbar button, after the surface in the shadow root like the real ToolSwitcher.
const button = document.createElement("button");
button.className = INTERACTIVE_CLASS;
button.textContent = "Done";
button.style.cssText = "position: fixed; right: 20px; bottom: 100px; width: 80px; height: 40px;";
let toolbarClicks = 0;
button.addEventListener("click", () => toolbarClicks++);
ui.shadow.appendChild(button);

const hostEvents: string[] = [];
for (const type of HOST_EVENTS) {
  document.addEventListener(type, () => hostEvents.push(`doc-capture:${type}`), true);
  document.addEventListener(type, () => hostEvents.push(`doc:${type}`));
  window.addEventListener(type, () => hostEvents.push(`win:${type}`));
}

function name(node: Element | null): string | null {
  if (node === null) return null;
  if (node === surface.element) return "surface";
  if (node === button) return "toolbar";
  return node.id || node.tagName.toLowerCase();
}

const ppCheck = {
  /** `ui.shadow.elementFromPoint` through the closed root reference. */
  shadowHit: (x: number, y: number) => name(ui.shadow.elementFromPoint(x, y)),
  /** `document.elementFromPoint`, which sees only the retargeted host. */
  documentHit: (x: number, y: number) => name(document.elementFromPoint(x, y)),
  hostAt: (x: number, y: number) => name(surface.hostElementAt(x, y)),
  /** A closed root's internals stay hidden from the page. */
  hostShadowRoot: () => ui.host.shadowRoot,
  setTool: (tool: "area" | "arrow") => surface.mount(tool),
  state: () => ({
    strokes: draft.strokes().map((s) => ({
      host: name(s.host),
      points: s.points.length / 2,
      layers: [...s.layers].map((key) => (key === FLOW ? "flow" : name(key))),
    })),
    arrows: draft.arrows().map((a) => ({
      host: name(a.host),
      layers: [...a.layers].map((key) => (key === FLOW ? "flow" : name(key))),
    })),
    activePoints: (draft.activeStroke()?.points.length ?? 0) / 2,
    drawing: surface.drawing,
    hostEvents: [...hostEvents],
    toolbarClicks,
    selected: [...selected],
  }),
  reset: () => {
    draft.reset();
    hostEvents.length = 0;
    selected.length = 0;
    toolbarClicks = 0;
  },
};

Object.assign(globalThis, { ppCheck });
export type PpCheck = typeof ppCheck;
