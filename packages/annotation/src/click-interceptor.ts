// ClickInterceptor: runs inside the ReviewModeController's document-level capture listeners.
// Host page pointer and mouse events are stopped before any host listener runs and their default
// actions are prevented (Req 12.1, 12.3). A primary click, or Enter on the highlighted focused
// element, selects that element (Req 12.2). Events inside the UiRoot pass through untouched so the
// Composer, Pins and launcher keep working (Req 12.6). Listener lifetime belongs to the
// controller, which removes everything on disable (Req 12.4, 12.5, 12.7).
import type { ReviewModeContext, ReviewModeHooks } from "./review-mode";
import { isInsideUiRoot, type UiRoot } from "./ui-root";

/** Receives the selected host element and the viewport point to anchor to. */
export type SelectHandler = (target: Element, clientX: number, clientY: number) => void;

export interface ClickInterceptorOptions {
  ui: UiRoot;
  onSelect: SelectHandler;
}

export type ClickInterceptor = Required<Pick<ReviewModeHooks, "onPointerEvent" | "onKeydown">>;

function asElement(target: EventTarget | null): Element | null {
  return target !== null && (target as Node).nodeType === 1 ? (target as Element) : null;
}

function block(event: Event): void {
  event.preventDefault();
  event.stopPropagation();
  // Also keeps later document-level capture listeners added by the host from running.
  event.stopImmediatePropagation();
}

export function createClickInterceptor(options: ClickInterceptorOptions): ClickInterceptor {
  const { ui, onSelect } = options;

  function onPointerEvent(event: Event): void {
    if (isInsideUiRoot(ui, event)) return;
    block(event);
    if (event.type !== "click") return;
    const mouse = event as MouseEvent;
    if (mouse.button !== 0) return;
    const target = asElement(event.target);
    if (target !== null) onSelect(target, mouse.clientX, mouse.clientY);
  }

  function onKeydown(event: KeyboardEvent, ctx: ReviewModeContext): boolean {
    if (event.key !== "Enter" || event.isComposing) return false;
    if (isInsideUiRoot(ui, event)) return false;
    const highlighted = ctx.highlighted;
    if (highlighted === null || ui.doc.activeElement !== highlighted) return false;
    if (isInsideUiRoot(ui, highlighted)) return false;
    block(event);
    const rect = highlighted.getBoundingClientRect();
    onSelect(highlighted, rect.left + rect.width / 2, rect.top + rect.height / 2);
    return true;
  }

  return { onPointerEvent, onKeydown };
}
