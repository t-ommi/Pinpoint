// initAnnotation: the single entry point of the Annotation_Package (Req 32.5 to 32.8).
//
// annotation-tools (task 9.5): the ToolController and its PaintSurface, KeyboardMarkup and
// PaintLayer, the Area Done and Group flows, the AreaHighlightRenderer, the Markup-aware Pins,
// the reattach flow with "Repaint", the MarkupEditFlow and the ConflictDialog are created here.
// Every pointer and key event still arrives through the ReviewModeController's one listener set,
// so no document or window listener is added (Req 1.3, 12.2). Optional Host_Interface members
// (`api.patchMarkup` and the PanelHost Markup members) are used only when present (Req 11.2).
import type { Anchor, FeedbackDTO } from "@pinpoint/shared";
import { generateAnchor } from "./anchor-generator";
import { isUnlocated, resolveAnchor, resolveReferenceByContent } from "./anchor-resolver";
import type { AreaBuilderEnv } from "./area/area-builder";
import { windowScheduler } from "./area/compute-area";
import { createClickInterceptor, type SelectHandler } from "./click-interceptor";
import { createComposer } from "./composer";
import { createConflictDialog } from "./conflict";
import {
  createFeedbackStore,
  type FeedbackStore,
  type FeedbackStoreGroupItem,
} from "./feedback-store";
import { createGroupDraft, type GroupDraft } from "./group/group-draft";
import { createHighlighter } from "./highlighter";
import type {
  ApiClient,
  AuthProvider,
  MarkupStateItem,
  PanelHost,
  ScrollRequest,
  Storage,
} from "./hosts";
import { mountInPagePanel, type PanelMarkupState } from "./in-page-panel";
import { createMarkupEditFlow, type MarkupEditFlow } from "./markup-edit";
import { createNotice, SELECTION_ERROR_MESSAGE } from "./notice";
import { createKeyboardMarkup } from "./paint/keyboard-markup";
import { createMarkupDraft, MAX_ARROWS } from "./paint/markup-draft";
import { createPaintLayer } from "./paint/paint-layer";
import { createPaintSurface } from "./paint/paint-surface";
import { createPinRenderer } from "./pin-renderer";
import { createPositionLoop } from "./position-loop";
import { createReattachFlow } from "./reattach";
import { areaHighlightEntries, createAreaHighlightRenderer } from "./render/area-highlight";
import { placeAreaOn } from "./render/markup-resolver";
import { createResolveWatcher } from "./resolve-watcher";
import { SELECTION_CLASS } from "./styles";
import { createReviewModeController, type ReviewModeHooks } from "./review-mode";
import { createAreaDoneFlow } from "./tools/area-done";
import {
  createToolController,
  type EditPort,
  type GroupPort,
  type SurfacePort,
} from "./tools/tool-controller";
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

function hasVersion(feedback: FeedbackDTO): boolean {
  const v = feedback.markupVersion;
  return typeof v === "number" && Number.isInteger(v) && v >= 1;
}

/**
 * Whether a located Area item shows the Moved_Indicator: its Content_Anchors did not resolve, or
 * they disagree (Req 19.5, 19.6). Areas without Content_Anchors never move this way.
 */
function itemMoved(item: FeedbackStoreGroupItem<Element>): boolean {
  const area = item.area;
  if (area === null || item.target === null) return false;
  if ((area.contentAnchors ?? []).length === 0) return false;
  const placement = placeAreaOn(area, item.target, item.contentTargets);
  if (placement !== null) return placement.moved;
  return item.contentTargets.every((t) => t === null || !t.isConnected);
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

  // Validated above.
  const api = opts.api as ApiClient;
  const panel = opts.panel as PanelHost;
  const storage = opts.storage as Storage;

  // createUiRoot appends the host as its last step, so a failure leaves nothing in the page.
  const ui: UiRoot = createUiRoot(doc);
  const view = doc.defaultView;
  let destroyed = false;
  const notice = createNotice(ui);
  const notify = (text: string, tone: "info" | "error") => notice.show(text, tone);
  const composer = createComposer({
    ui,
    api,
    onCreated: (feedback) => {
      // The store notifies its subscribers, so the Pin renders (Req 16.5).
      store.add(feedback);
      panel.notifyFeedbackChanged({ kind: "created", feedbackId: feedback.id });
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
    // In a Markup_Edit the selection replaces or adds an item (annotation-tools Req 17.4, 17.5).
    if (reviewMode.state.kind === "editMarkup") {
      edit.select(target, clientX, clientY);
      return;
    }
    if (reviewMode.state.kind !== "select") return;
    // With the Group toggle on, the selection becomes a Group_Item (annotation-tools Req 16.2).
    if (groupDraft?.onSelect(target, clientX, clientY) === true) return;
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
    // Events on the PaintSurface belong to the painting tools; everything else gets the mvp
    // treatment (annotation-tools design "PaintSurface").
    onPointerEvent: (event, ctx) => {
      if (paintSurface.onPointerEvent(event)) return;
      interceptor.onPointerEvent(event, ctx);
    },
    onPointerMove: (event) => void paintSurface.onPointerMove(event),
    onKeydown: (event, ctx) =>
      keyboard.onKeydown(event) ||
      interceptor.onKeydown(event, ctx) ||
      (shortcutsApply(event) && tools.onKeydown(event)),
    onEscape: () => tools.onEscape(),
    isComposerOpen: () => composer.isOpen,
    closeComposer: () => composer.close(),
  };
  // Every on/off transition, including Escape inside the page, is reported to the PanelHost so
  // the integration's own controls stay in sync. `select`, `reattach` and `editMarkup` all count
  // as on; the reattach target is reported too (Req 28.3).
  let reported = "off";
  const reviewMode = createReviewModeController({
    ui,
    hooks: reviewHooks,
    onChange: (state) => {
      // Transitions only happen after setup, so the flows below exist by then.
      tools.setMode(state);
      reattach.sync();
      edit.sync();
      if (state.kind === "off") conflict.hide();
      publishMarkup();
      const key =
        state.kind === "reattach"
          ? `reattach:${state.feedbackId}`
          : state.kind === "off"
            ? "off"
            : "on";
      if (key === reported) return;
      reported = key;
      if (state.kind === "reattach") panel.notifyReviewMode(true, state.feedbackId);
      else panel.notifyReviewMode(state.kind !== "off");
    },
  });
  const isExcluded = (node: Node) => isInsideUiRoot(ui, node);
  /**
   * Tool shortcuts apply to keys from the host page and from the tools' own UI (toolbar,
   * keyboard Markup target). Keys aimed at other Pinpoint UI, such as the panel, reach it
   * untouched (mvp Req 12.6).
   */
  const shortcutsApply = (event: Event): boolean => {
    if (event.target !== ui.host) return true;
    const active = ui.shadow.activeElement;
    return (
      active === null ||
      tools.switcher.element.contains(active) ||
      keyboard.element.contains(active) ||
      paintSurface.element.contains(active)
    );
  };
  const resolve = (anchor: Anchor): Element | null => {
    const found = resolveAnchor(anchor, doc, isExcluded);
    return isUnlocated(found) ? null : found;
  };
  // A broad Reference element whose content was reordered is found through its Content_Anchors
  // (annotation-tools Req 19.4).
  const resolveReference = (anchor: Anchor, contents: readonly Element[]): Element | null => {
    const found = resolveReferenceByContent(anchor, contents, doc, isExcluded);
    return isUnlocated(found) ? null : found;
  };
  const store: FeedbackStore<Element> = createFeedbackStore({
    api,
    resolve,
    resolveReference,
    markup: true,
  });

  // --- Stored Markup: Area_Highlights and Pins (annotation-tools Req 7, 16.8, 19.5) -----------
  const areas = createAreaHighlightRenderer({ ui, storage });
  // Pins open threads through the PanelHost (Req 18.5) and follow every store change.
  const pins = createPinRenderer({
    ui,
    panel,
    markup: { itemsFor: (id) => store.itemsFor(id), areas },
  });
  /** The Feedback whose stored Markup is hidden during its Markup_Edit (Req 17.2). */
  let hiddenId: string | null = null;
  const renderMarkup = () => {
    pins.render(store.items().filter((i) => i.feedback.id !== hiddenId));
    areas.render(areaHighlightEntries(store).filter((e) => e.id !== hiddenId));
  };

  // --- Panel Markup state (annotation-tools Req 16.10, 17.1, 19.5, 19.7) ----------------------
  const markupStates = new Map<string, PanelMarkupState>();
  const markupListeners = new Set<() => void>();
  let panelMarkupKey = "";
  let hostMarkupKey: string | null = null;
  const editing = (id: string) =>
    reviewMode.state.kind === "editMarkup" && reviewMode.state.feedbackId === id;
  const itemReattachable = (
    feedback: FeedbackDTO,
    items: readonly FeedbackStoreGroupItem<Element>[],
    index: number,
  ): boolean =>
    items.length > 1 &&
    items[index]!.target === null &&
    api.patchMarkup !== undefined &&
    feedback.canEditMarkup === true &&
    hasVersion(feedback) &&
    (index === 0 || items[0]!.anchor !== null);
  const markupStateOf = (feedback: FeedbackDTO): PanelMarkupState | null => {
    const items = store.itemsFor(feedback.id);
    if (items === null) return null;
    const id = feedback.id;
    return {
      area: items.some((i) => i.area !== null),
      located: items.map((i) => i.target !== null),
      moved: items.some(itemMoved),
      // "Edit markup" while Review_Mode is on (Req 17.1); never for Unlocated_Feedback (17.12).
      canEdit: reviewMode.state.kind !== "off" && !editing(id) && edit.canEdit(id),
      reattachable: items.map((_, i) => itemReattachable(feedback, items, i)),
    };
  };
  /** Recomputes the Markup state and reports changes to the panel and the PanelHost. */
  function publishMarkup(): void {
    if (destroyed) return;
    markupStates.clear();
    const hostItems: MarkupStateItem[] = [];
    for (const { feedback } of store.items()) {
      const state = markupStateOf(feedback);
      if (state === null) continue;
      markupStates.set(feedback.id, state);
      const group = state.located.length > 1;
      if (!state.area && !group) continue;
      hostItems.push({
        feedbackId: feedback.id,
        moved: state.moved,
        ...(group ? { groupItemsLocated: state.located.slice(1) } : {}),
      });
    }
    const panelKey = JSON.stringify([...markupStates]);
    if (panelKey !== panelMarkupKey) {
      panelMarkupKey = panelKey;
      for (const cb of [...markupListeners]) cb();
    }
    const hostKey = JSON.stringify(hostItems);
    // Nothing to report until the first Markup state; afterwards every change, including none.
    if (hostKey !== (hostMarkupKey ?? "[]")) {
      hostMarkupKey = hostKey;
      panel.notifyMarkupState?.(hostItems);
    }
  }

  // A panel from createInPagePanel renders inside this UiRoot (Req 27.6); other PanelHosts
  // (the Bridge) live elsewhere and get null here.
  const unmountPanel = mountInPagePanel(panel, {
    ui,
    loadState: () => store.loadState,
    retryList: () => void store.reload(),
    refreshList: () => void store.reload(),
    onFeedbackUpdated: (feedback) => void store.update(feedback),
    markupState: (id) => markupStates.get(id) ?? null,
    onMarkupChange: (cb) => {
      markupListeners.add(cb);
      return () => void markupListeners.delete(cb);
    },
    editMarkup: (id) => {
      if (!destroyed) edit.start(id);
    },
    reattachItem: (id, index) => {
      if (!destroyed) reattach.startItem(id, index);
    },
  });
  // The thread selected in the panel: outline its element and mark its Pins and Areas (Req 25.4,
  // annotation-tools Req 7.4).
  const selection = createHighlighter(ui, SELECTION_CLASS);
  const selectionLoop = createPositionLoop(view, () => selection.refresh());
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
    // An Area item is shown by its emphasized Area_Highlight, not by an outline of its
    // Reference element, which may be as broad as `body`.
    const located = store.itemsFor(feedbackId)?.find((i) => i.target === target);
    if (located === undefined || located.area === null) selection.track(target);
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

  // --- Drawing tools (annotation-tools Req 1 to 3, 13, 15, 16, 18) ----------------------------
  const draft = createMarkupDraft((node) => node.getBoundingClientRect());
  const builder: AreaBuilderEnv = {
    isExcluded,
    // Done computes the shape in slices of at most 8 ms (Req 12.1).
    ...(view !== null ? { scheduler: windowScheduler(view) } : {}),
  };
  const layer = createPaintLayer({
    ui,
    draft,
    selectedArrow: () => tools.selectedArrow,
  });
  const announce = (text: string) => tools.announce(text);
  // One ConflictDialog for the reattach flow, the MarkupEditFlow and the ToolController.
  const conflict = createConflictDialog({ ui, resolve, announce });
  const paintSurface = createPaintSurface({
    ui,
    draft,
    onMarkupChanged: () => tools.markupChanged(),
    onDraw: () => layer.draw(),
    onSelect,
    onStrokeEnd: (result) => tools.lassoEnded(result),
    onArrowEnd: (result) => {
      if (result.kind === "limit_reached")
        notify(
          `Limit of ${MAX_ARROWS} arrows reached. Delete or undo an arrow to add more.`,
          "error",
        );
      groupDraft?.onArrowEnd(result);
    },
  });
  const keyboard = createKeyboardMarkup({
    ui,
    draft,
    announce,
    onMarkupChanged: () => tools.markupChanged(),
    onDraw: () => layer.redraw(),
  });
  // The pointer surface and the keyboard target are mounted, suspended and removed together.
  const surface: SurfacePort = {
    mount(tool) {
      paintSurface.mount(tool);
      keyboard.mount(tool);
    },
    unmount() {
      paintSurface.unmount();
      keyboard.unmount();
    },
    destroy() {
      paintSurface.destroy();
      keyboard.destroy();
    },
  };
  const suspender = {
    setSuspended(suspended: boolean) {
      paintSurface.setSuspended(suspended);
      keyboard.setSuspended(suspended);
    },
  };
  // The GroupDraft and MarkupEditFlow render into the ToolSwitcher, so they are created after the
  // ToolController, which reads them through these ports.
  let groupDraft: GroupDraft | null = null;
  let editFlow: MarkupEditFlow | null = null;
  const groupPort: GroupPort = {
    get size() {
      return groupDraft?.size ?? 0;
    },
    clear: () => groupDraft?.clear(),
  };
  const editPort: EditPort = {
    get isOpen() {
      return editFlow?.isOpen === true;
    },
    cancel: () => editFlow?.cancel(),
  };
  const areaDone = createAreaDoneFlow({
    draft,
    composer,
    notify,
    surface: suspender,
    layer,
    onDraftChanged: () => tools.markupChanged(),
    isActive: () => tools.active,
    builder,
  });
  const tools = createToolController({
    ui,
    draft,
    surface,
    layer,
    group: groupPort,
    edit: editPort,
    conflict,
    areas,
    isComposerOpen: () => composer.isOpen,
    canRepaint: (id) => reattach.canRepaint(id),
    onDone: (ctx) => {
      // Each flow ignores the Done of the others.
      if (ctx.mode.kind === "reattach") {
        reattach.onDone(ctx);
        return;
      }
      if (ctx.mode.kind === "editMarkup") return edit.onDone(ctx);
      areaDone.onDone(ctx);
      return groupDraft?.onDone(ctx);
    },
    isKeyboardSelectionActive: () => keyboard.active,
    notify,
  });
  groupDraft = createGroupDraft({
    slot: tools.switcher.groupSlot,
    draft,
    composer,
    notify,
    layer,
    surface: suspender,
    announce,
    onChange: () => tools.refresh(),
    onDraftChanged: () => tools.markupChanged(),
    collecting: () => tools.state.group && reviewMode.state.kind === "select",
    isActive: () => tools.active,
    builder,
    isExcluded,
    page: store.canonicalUrl,
  });
  const group: GroupDraft = groupDraft;

  // Reattach from the workspace sidebar (`reattach.start`) or the In_Page_Panel (Req 28.3), with
  // "Repaint" and one-item reattachment (annotation-tools Req 10, 16.12).
  const reattach = createReattachFlow({
    ui,
    api,
    panel,
    store,
    reviewMode,
    notice,
    isExcluded,
    beforeStart: () => {
      composer.close();
      clearSelection();
    },
    conflict,
    repaint: { draft, builder, surface: suspender },
  });
  const edit: MarkupEditFlow = createMarkupEditFlow({
    ui,
    slot: tools.switcher.groupSlot,
    api,
    panel,
    store,
    reviewMode,
    draft,
    notice,
    isExcluded,
    hide: (id) => {
      hiddenId = id;
      renderMarkup();
    },
    show: (id) => {
      if (hiddenId !== id) return;
      hiddenId = null;
      renderMarkup();
    },
    setTool: (tool) => void tools.setTool(tool),
    layer,
    surface: suspender,
    onDraftChanged: () => tools.markupChanged(),
    onChange: () => tools.refresh(),
    announce,
    beforeStart: () => {
      composer.close();
      clearSelection();
      group.clear();
    },
    conflict,
    builder,
  });
  editFlow = edit;

  const unsubscribeReattach = panel.onReattachRequested((id) => {
    if (!destroyed) reattach.start(id);
  });
  // Optional PanelHost members (annotation-tools Req 16.12, 17.1); absent on older panels.
  const unsubscribeEditRequested = panel.onMarkupEditRequested?.((id) => {
    if (!destroyed) edit.start(id);
  });
  const unsubscribeItemReattach = panel.onItemReattachRequested?.((id, index) => {
    if (!destroyed) reattach.startItem(id, index);
  });
  const unsubscribeStore = store.subscribe(() => {
    const items = store.items();
    const loadKind = store.loadState.kind;
    const pending = loadKind === "idle" || loadKind === "loading" ? null : pendingScroll;
    renderMarkup();
    // A selection whose element is gone (Page change, removed element) is cleared.
    const active = pins.activeId;
    if (active !== null && store.located.get(active) !== selectedTarget) clearSelection();
    publishMarkup();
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
  // and Areas because the page layout may have moved (Req 15.9, 15.10, 18.3, 18.4, 18.8).
  const watcher = createResolveWatcher({
    doc,
    isExcluded,
    pass: () => {
      store.reresolve((target) => !target.isConnected);
      pins.refresh();
      areas.refresh();
      conflict.refresh();
      selection.refresh();
      publishMarkup();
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
      // Turning Review_Mode off removes the surface, layer and the tool
      // listeners before anything else is torn down (annotation-tools Req 1.7, 12.2).
      reviewMode.destroy();
      watcher.destroy();
      unsubscribeStore();
      unsubscribeThreadSelected();
      unsubscribeScroll();
      pendingScroll = null;
      unsubscribeReattach();
      unsubscribeEditRequested?.();
      unsubscribeItemReattach?.();
      markupListeners.clear();
      reattach.destroy();
      edit.destroy();
      group.destroy();
      conflict.destroy();
      tools.destroy();
      unmountPanel?.();
      selectionLoop.destroy();
      selection.destroy();
      pins.destroy();
      areas.destroy();
      store.destroy();
      destroyed = true;
      ui.remove();
    },
    setPageUrl(rawUrl: string) {
      if (destroyed) return;
      const changed = store.setPageUrl(rawUrl);
      // A draft Group asks before it is discarded on the new Page (annotation-tools Req 16.6).
      group.setPage(store.canonicalUrl);
      // The Feedback being reattached or edited belongs to the previous Page.
      const kind = reviewMode.state.kind;
      if (changed && (kind === "reattach" || kind === "editMarkup")) reviewMode.disable();
    },
  };
  return handle;
}
