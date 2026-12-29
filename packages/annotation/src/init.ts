// initAnnotation: the single entry point of the Annotation_Package (Req 32.5 to 32.8).
import { generateAnchor } from "./anchor-generator";
import { isUnlocated, resolveAnchor } from "./anchor-resolver";
import { createClickInterceptor, type SelectHandler } from "./click-interceptor";
import { createComposer } from "./composer";
import { createFeedbackStore, type FeedbackStore } from "./feedback-store";
import { createHighlighter } from "./highlighter";
import type { ApiClient, AuthProvider, PanelHost, ScrollRequest, Storage } from "./hosts";
import { mountInPagePanel } from "./in-page-panel";
import { createNotice, SELECTION_ERROR_MESSAGE } from "./notice";
import { createPinRenderer } from "./pin-renderer";
import { createPositionLoop } from "./position-loop";
import { createReattachFlow } from "./reattach";
import { createResolveWatcher } from "./resolve-watcher";
import { SELECTION_CLASS } from "./styles";
import { createReviewModeController, type ReviewModeHooks } from "./review-mode";
import { createUiRoot, isInsideUiRoot, type UiRoot } from "./ui-root";

export interface AnnotationOptions {
  projectId: string;
  auth: AuthProvider;
  api: ApiClient;
  storage: Storage;
  panel: PanelHost;
  /** Defaults to the global `document`; injectable for tests. */
  document?: Document;
}

export interface AnnotationHandle {
  /** Turns Review_Mode on. No-op while on or after destroy. */
  enable(): void;
  /** Turns Review_Mode off. No-op while off or after destroy. */
  disable(): void;
  /** Turns Review_Mode off and removes every Pinpoint element and listener. Later calls are no-ops. */
  destroy(): void;
  /** Called by the integration on SPA navigation. Invalid URLs and calls after destroy are ignored. */
  setPageUrl(rawUrl: string): void;
}

export type AnnotationArgument = "projectId" | "auth" | "api" | "storage" | "panel" | "document";

export class AnnotationInitError extends Error {
  readonly missing: readonly AnnotationArgument[];
  constructor(missing: readonly AnnotationArgument[]) {
    super(`initAnnotation: missing required argument(s): ${missing.join(", ")}`);
    this.name = "AnnotationInitError";
    this.missing = missing;
  }
}

const HOST_INTERFACE_KEYS = ["auth", "api", "storage", "panel"] as const;

function isObjectLike(value: unknown): boolean {
  return (typeof value === "object" && value !== null) || typeof value === "function";
}

function resolveDocument(opts: Partial<AnnotationOptions>): Document | null {
  if (opts.document !== undefined) return isObjectLike(opts.document) ? opts.document : null;
  return typeof document === "undefined" ? null : document;
}

/**
 * Clamps a requested scroll position into the Page's scrollable range `[0, maxX] × [0, maxY]`
 * (Req 4.6). A negative or non-finite bound counts as 0, and a non-finite request as 0.
 */
export function clampScroll(
  request: { x: number; y: number },
  range: { maxX: number; maxY: number },
): { x: number; y: number } {
  const clamp = (value: number, max: number) => {
    const upper = Number.isFinite(max) && max > 0 ? max : 0;
    if (!Number.isFinite(value) || value <= 0) return 0;
    return value > upper ? upper : value;
  };
  return { x: clamp(request.x, range.maxX), y: clamp(request.y, range.maxY) };
}

/** Scrolls `win` to the request clamped to the document's scrollable range. */
function applyScroll(win: Window, doc: Document, request: ScrollRequest): void {
  const root = doc.documentElement;
  const position = clampScroll(
    { x: request.scrollX, y: request.scrollY },
    { maxX: root.scrollWidth - win.innerWidth, maxY: root.scrollHeight - win.innerHeight },
  );
  try {
    win.scrollTo(position.x, position.y);
  } catch {
    // An environment without scrolling (or a throwing override) leaves the position as is.
  }
}

export function initAnnotation(options: AnnotationOptions): AnnotationHandle {
  // Validate everything before touching the DOM (Req 32.6).
  const opts: Partial<AnnotationOptions> = isObjectLike(options) ? options : {};
  const missing: AnnotationArgument[] = [];
  if (typeof opts.projectId !== "string" || opts.projectId.trim() === "") missing.push("projectId");
  for (const key of HOST_INTERFACE_KEYS) if (!isObjectLike(opts[key])) missing.push(key);
  const doc = resolveDocument(opts);
  if (doc === null || !doc.documentElement) missing.push("document");
  if (missing.length > 0 || doc === null) throw new AnnotationInitError(missing);

  // createUiRoot appends the host as its last step, so a failure leaves nothing in the page.
  const ui: UiRoot = createUiRoot(doc);
  let destroyed = false;
  const notice = createNotice(ui);
  const composer = createComposer({
    ui,
    api: opts.api as ApiClient,
    onCreated: (feedback) => {
      // The store notifies its subscribers, so the Pin renders (Req 16.5).
      store.add(feedback);
      (opts.panel as PanelHost).notifyFeedbackChanged({ kind: "created", feedbackId: feedback.id });
      notice.show("Feedback added.");
    },
  });
  // A selection opens or moves the Composer; a failed Anchor shows an error and keeps it closed
  // with Review_Mode on (Req 13.9, 16.1, 16.10).
  const onSelect: SelectHandler = (target, clientX, clientY) => {
    // In reattach mode the selection sends only a new Anchor, without the Composer (Req 28.4).
    if (reviewMode.state.kind === "reattach") {
      reattach.select(target, clientX, clientY);
      return;
    }
    if (reviewMode.state.kind !== "select") return;
    const anchor = generateAnchor(target, clientX, clientY, { isExcluded });
    if (!anchor.ok) {
      composer.close();
      notice.show(SELECTION_ERROR_MESSAGE, "error");
      return;
    }
    notice.hide();
    composer.open(target, anchor.value);
  };
  const interceptor = createClickInterceptor({ ui, onSelect });
  const reviewHooks: ReviewModeHooks = {
    onPointerEvent: interceptor.onPointerEvent,
    onKeydown: interceptor.onKeydown,
    isComposerOpen: () => composer.isOpen,
    closeComposer: () => composer.close(),
  };
  // Every on/off transition, including Escape inside the page, is reported to the PanelHost so
  // the integration's own controls stay in sync. `select` and `reattach` both count as on; the
  // reattach target is reported too (Req 28.3).
  let reported = "off";
  const reviewMode = createReviewModeController({
    ui,
    hooks: reviewHooks,
    onChange: (state) => {
      // Transitions only happen after setup, so the flow below exists by then.
      reattach.sync();
      const key = state.kind === "reattach" ? `reattach:${state.feedbackId}` : state.kind;
      if (key === reported) return;
      reported = key;
      const panelHost = opts.panel as PanelHost;
      if (state.kind === "reattach") panelHost.notifyReviewMode(true, state.feedbackId);
      else panelHost.notifyReviewMode(state.kind === "select");
    },
  });
  const isExcluded = (node: Node) => isInsideUiRoot(ui, node);
  const store: FeedbackStore<Element> = createFeedbackStore({
    // Validated above.
    api: opts.api as ApiClient,
    resolve: (anchor) => {
      const found = resolveAnchor(anchor, doc, isExcluded);
      return isUnlocated(found) ? null : found;
    },
  });
  const panel = opts.panel as PanelHost;
  // Pins open threads through the PanelHost (Req 18.5) and follow every store change.
  const pins = createPinRenderer({ ui, panel });
  // A panel from createInPagePanel renders inside this UiRoot (Req 27.6); other PanelHosts
  // (the Bridge) live elsewhere and get null here.
  const unmountPanel = mountInPagePanel(panel, {
    ui,
    loadState: () => store.loadState,
    retryList: () => void store.reload(),
    refreshList: () => void store.reload(),
    onFeedbackUpdated: (feedback) => void store.update(feedback),
  });
  // The thread selected in the panel: outline its element and mark its Pin (Req 25.4).
  const selection = createHighlighter(ui, SELECTION_CLASS);
  const selectionLoop = createPositionLoop(doc.defaultView, () => selection.refresh());
  let selectedTarget: Element | null = null;
  const clearSelection = () => {
    if (selectedTarget !== null) selectionLoop.unobserve(selectedTarget);
    selectedTarget = null;
    selection.hide();
    pins.setActive(null);
  };
  // `scroll` is false after a `scroll.to` request, which owns the scroll position (Req 4.7).
  const selectThread = (feedbackId: string, scroll = true) => {
    const target = store.located.get(feedbackId);
    // Unlocated (or unknown) Feedback: no scrolling and no active Pin (Req 25.9, 4.9).
    if (target === undefined || !target.isConnected) {
      clearSelection();
      return;
    }
    clearSelection();
    if (scroll && typeof target.scrollIntoView === "function")
      target.scrollIntoView({ block: "center", inline: "nearest" });
    selectedTarget = target;
    selectionLoop.observe(target);
    selection.track(target);
    pins.setActive(feedbackId);
  };
  const unsubscribeThreadSelected = panel.onThreadSelected((id) => selectThread(id));
  // Recreate_Mode `scroll.to` (Req 4.6, 4.7, 4.9): scroll to the clamped position, then
  // highlight the Feedback and activate its Pin without scrolling again, then report
  // `scroll.applied`. While the Page's Feedback is still loading, the highlight waits for it.
  let pendingScroll: ScrollRequest | null = null;
  const finishScroll = (request: ScrollRequest) => {
    pendingScroll = null;
    selectThread(request.feedbackId, false);
    panel.notifyScrollApplied?.(request.feedbackId);
  };
  const unsubscribeScroll =
    panel.onScrollRequested?.((request) => {
      if (destroyed) return;
      const win = doc.defaultView;
      if (win !== null) applyScroll(win, doc, request);
      const state = store.loadState.kind;
      if (state === "idle" || state === "loading") pendingScroll = request;
      else finishScroll(request);
    }) ?? (() => {});
  // Reattach from the workspace sidebar (`reattach.start`) or the In_Page_Panel (Req 28.3).
  const reattach = createReattachFlow({
    ui,
    api: opts.api as ApiClient,
    panel,
    store,
    reviewMode,
    notice,
    isExcluded,
    beforeStart: () => {
      composer.close();
      clearSelection();
    },
  });
  const unsubscribeReattach = panel.onReattachRequested((id) => {
    if (!destroyed) reattach.start(id);
  });
  const unsubscribeStore = store.subscribe(() => {
    const items = store.items();
    const loadKind = store.loadState.kind;
    const pending = loadKind === "idle" || loadKind === "loading" ? null : pendingScroll;
    pins.render(items);
    // A selection whose element is gone (Page change, removed element) is cleared.
    const active = pins.activeId;
    if (active !== null && store.located.get(active) !== selectedTarget) clearSelection();
    panel.showFeedbackList(
      items.map((i) => ({
        feedback: i.feedback,
        pinNumber: i.pinNumber,
        located: i.target !== null,
      })),
    );
    // A `scroll.to` that arrived while the Feedback was loading, now that the Pins exist.
    if (pending !== null) finishScroll(pending);
  });
  // Host page DOM changes retry unlocated Feedback and drop removed targets; a change in the
  // located set re-renders through the subscription above, and every pass re-measures the Pins
  // because the page layout may have moved (Req 15.9, 15.10, 18.3, 18.4, 18.8).
  const watcher = createResolveWatcher({
    doc,
    isExcluded,
    pass: () => {
      store.reresolve((target) => !target.isConnected);
      pins.refresh();
      selection.refresh();
    },
  });
  const handle: AnnotationHandle = {
    enable() {
      if (destroyed) return;
      reviewMode.enable();
    },
    disable() {
      if (destroyed) return;
      composer.close();
      reviewMode.disable();
    },
    destroy() {
      if (destroyed) return;
      composer.destroy();
      notice.destroy();
      reviewMode.destroy();
      watcher.destroy();
      unsubscribeStore();
      unsubscribeThreadSelected();
      unsubscribeScroll();
      pendingScroll = null;
      unsubscribeReattach();
      reattach.destroy();
      unmountPanel?.();
      selectionLoop.destroy();
      selection.destroy();
      pins.destroy();
      store.destroy();
      destroyed = true;
      ui.remove();
    },
    setPageUrl(rawUrl: string) {
      if (destroyed) return;
      // The Feedback being reattached belongs to the previous Page.
      if (store.setPageUrl(rawUrl) && reviewMode.state.kind === "reattach") reviewMode.disable();
    },
  };
  return handle;
}
