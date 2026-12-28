// ReviewModeController: owns Review_Mode state and its single capture-phase listener set
// (Req 11.1, 12.4, 12.7). Every listener is registered with one AbortController's signal, so
// `disable()` removes all of them synchronously with one `abort()` call.
import { createHighlighter, type Highlighter } from "./highlighter";
import { isInsideUiRoot, type UiRoot } from "./ui-root";

export type ReviewModeState =
  | { readonly kind: "off" }
  | { readonly kind: "select" }
  | { readonly kind: "reattach"; readonly feedbackId: string }
  /** A Markup_Edit of one Feedback item (annotation-tools Req 17). Counts as on. */
  | { readonly kind: "editMarkup"; readonly feedbackId: string };

/** The five pointer and mouse events the ClickInterceptor stops (Req 12.3). */
export const INTERCEPTED_EVENTS = [
  "pointerdown",
  "mousedown",
  "pointerup",
  "mouseup",
  "click",
] as const;
export type InterceptedEventType = (typeof INTERCEPTED_EVENTS)[number];

/** Read-only view of the controller handed to hooks. */
export interface ReviewModeContext {
  readonly state: ReviewModeState;
  /** The element the Highlighter currently outlines, if any. */
  readonly highlighted: Element | null;
  disable(): void;
}

/**
 * Extension points inside the listener set. Properties are read at event time, so later
 * components can assign them after the controller exists.
 */
export interface ReviewModeHooks {
  /** ClickInterceptor (task 6.5): every intercepted pointer/mouse event, in capture phase. */
  onPointerEvent?: (event: Event, ctx: ReviewModeContext) => void;
  /** ClickInterceptor (task 6.5): keydown before Escape handling. Return true to consume it. */
  onKeydown?: (event: KeyboardEvent, ctx: ReviewModeContext) => boolean;
  /**
   * ToolController (annotation-tools): every `pointermove`, from the existing capture listener,
   * before the outline is updated. Adds no listener of its own (annotation-tools Req 1.3).
   */
  onPointerMove?: (event: PointerEvent, ctx: ReviewModeContext) => void;
  /**
   * ToolController (annotation-tools): Escape, before the Composer and disable handling. Return
   * true when a step of the tool Escape order consumed it.
   */
  onEscape?: () => boolean;
  /** Composer (task 7.9): whether a Composer is open. */
  isComposerOpen?: () => boolean;
  /** Composer (task 7.9): close the open Composer (Escape with a Composer open). */
  closeComposer?: () => void;
}

export interface ReviewModeController extends ReviewModeContext {
  /** `off` to `select`. No-op while on or after destroy (Req 11.1, 12.7). */
  enable(): void;
  /** Enter `reattach(feedbackId)`; registers listeners only when coming from `off`. */
  startReattach(feedbackId: string): void;
  /** Enter `editMarkup(feedbackId)`; registers listeners only when coming from `off`. */
  startEdit(feedbackId: string): void;
  /**
   * From `reattach` or `editMarkup` back to `select`, keeping the listener set (annotation-tools
   * design, MarkupEditFlow). No-op while off, in `select` or after destroy.
   */
  returnToSelect(): void;
  /** Back to `off`: aborts every listener and removes the outline. No-op while off. */
  disable(): void;
  /** Disable and refuse further transitions. Idempotent. */
  destroy(): void;
}

export interface ReviewModeOptions {
  ui: UiRoot;
  hooks?: ReviewModeHooks;
  /** Called after each state change. */
  onChange?: (state: ReviewModeState) => void;
}

const OFF: ReviewModeState = { kind: "off" };
const SELECT: ReviewModeState = { kind: "select" };

function asElement(target: EventTarget | null): Element | null {
  return target !== null && (target as Node).nodeType === 1 ? (target as Element) : null;
}

export function createReviewModeController(options: ReviewModeOptions): ReviewModeController {
  const { ui, onChange } = options;
  const hooks: ReviewModeHooks = options.hooks ?? {};
  const doc = ui.doc;
  let state: ReviewModeState = OFF;
  let listeners: AbortController | null = null;
  let highlighter: Highlighter | null = null;
  let destroyed = false;

  function setState(next: ReviewModeState): void {
    state = next;
    onChange?.(next);
  }

  /** Outline a host element, or hide the outline for UiRoot and non-element targets (Req 11.4). */
  function highlightFrom(event: Event): void {
    if (highlighter === null) return;
    const target = asElement(event.target);
    if (target === null || isInsideUiRoot(ui, event)) highlighter.hide();
    else highlighter.track(target);
  }

  function onPointerMove(event: PointerEvent): void {
    hooks.onPointerMove?.(event, controller);
    highlightFrom(event);
  }

  function onKeydown(event: KeyboardEvent): void {
    if (hooks.onKeydown?.(event, controller) === true) return;
    if (event.key !== "Escape") return;
    // The tool Escape order runs first (annotation-tools design, ToolController).
    if (hooks.onEscape?.() === true) return;
    // Escape closes an open Composer first; otherwise it turns Review_Mode off (Req 11.6, 16.7).
    if (hooks.isComposerOpen?.() === true) hooks.closeComposer?.();
    else controller.disable();
  }

  function register(): void {
    const ac = new AbortController();
    const opts: AddEventListenerOptions = { capture: true, signal: ac.signal };
    listeners = ac;
    highlighter = createHighlighter(ui);

    doc.addEventListener("pointermove", onPointerMove, opts);
    doc.addEventListener("focusin", highlightFrom, opts);
    doc.addEventListener("keydown", onKeydown, opts);
    for (const type of INTERCEPTED_EVENTS) {
      doc.addEventListener(type, (event) => hooks.onPointerEvent?.(event, controller), opts);
    }
    // Hidden until the pointer re-enters a host element or a host element gets focus (Req 11.8).
    doc.documentElement.addEventListener("pointerleave", () => highlighter?.hide(), opts);

    const view = doc.defaultView;
    if (view !== null) {
      // Capture on the window also sees scrolls of nested scroll containers (Req 11.7).
      view.addEventListener("scroll", () => highlighter?.refresh(), opts);
      view.addEventListener("resize", () => highlighter?.refresh(), opts);
    }
  }

  function unregister(): void {
    listeners?.abort();
    listeners = null;
    highlighter?.destroy();
    highlighter = null;
  }

  const controller: ReviewModeController = {
    get state() {
      return state;
    },
    get highlighted() {
      return highlighter?.target ?? null;
    },
    enable() {
      if (destroyed || state.kind !== "off") return;
      register();
      setState(SELECT);
    },
    startReattach(feedbackId: string) {
      if (destroyed) return;
      if (state.kind === "reattach" && state.feedbackId === feedbackId) return;
      if (state.kind === "off") register();
      setState({ kind: "reattach", feedbackId });
    },
    startEdit(feedbackId: string) {
      if (destroyed) return;
      if (state.kind === "editMarkup" && state.feedbackId === feedbackId) return;
      if (state.kind === "off") register();
      setState({ kind: "editMarkup", feedbackId });
    },
    returnToSelect() {
      if (destroyed || state.kind === "off" || state.kind === "select") return;
      setState(SELECT);
    },
    disable() {
      if (state.kind === "off") return;
      unregister();
      setState(OFF);
    },
    destroy() {
      if (destroyed) return;
      controller.disable();
      destroyed = true;
    },
  };
  return controller;
}
