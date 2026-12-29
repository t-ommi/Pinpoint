// In_Page_Panel: the PanelHost used when the Widget is not framed by the Review_Workspace
// (Req 27.3 to 27.6). Vanilla DOM inside the Pinpoint_UI_Root with the Feedback list of the
// current Page ("Unlocated" badges, Status and Category filters), the thread view, the Reply
// composer and the Status control. It reaches data only through the ApiClient Host_Interface.
//
// Wiring (Req 32): the integration creates the panel with `createInPagePanel` and passes it to
// `initAnnotation` as its `panel`, like any other PanelHost. The UiRoot is private to the
// Annotation_Package, so `initAnnotation` recognizes a panel made here and mounts it into its
// own UiRoot; `destroy()` unmounts it. A new handle (after sign-out) mounts the same panel
// again with a fresh view. The panel must be passed as created: a copy (`{ ...panel }`) is a
// plain PanelHost and is not mounted.
//
// Controls follow the shared permission matrix (Req 27.5): the Status control needs
// `can(role, "feedback.status")`, the Reply composer `reply.create`, reattach
// `feedback.reattach`. Until `api.getMyRole()` answers, the Status shows as text and the Reply
// composer is hidden. User text reaches the DOM only through `textContent` (Req 19.8).
import {
  CATEGORIES,
  ContentEditInput,
  EditReplyInput,
  LIMITS,
  PRIORITIES,
  ReplyBodySchema,
  SELECTABLE_PRIORITIES,
  STATUSES,
  can,
  canOnItem,
  joinFeedbackText,
  splitFeedbackText,
  type Category,
  type FeedbackDTO,
  type ItemOperation,
  type Priority,
  type ReplyDTO,
  type RevisionDTO,
  type Role,
  type SelectablePriority,
  type Status,
} from "@pinpoint/shared";
import { openConfirm, type ConfirmDialog } from "./confirm-dialog";
import { el } from "./dom";
import { comparePinOrder, type FeedbackLoadState } from "./feedback-store";
import type {
  ApiClient,
  ApiErrorKind,
  ApiResult,
  EditResult,
  FeedbackChangeEvent,
  PanelFeedbackItem,
  PanelHost,
  ThreadDTO,
  Unsubscribe,
} from "./hosts";
import {
  INTERACTIVE_CLASS,
  CONFIRM_ACTIONS_CLASS,
  CONFIRM_BACKDROP_CLASS,
  CONFIRM_CLASS,
  PANEL_ACTIONS_CLASS,
  PANEL_BADGE_CLASS,
  PANEL_BADGES_CLASS,
  PANEL_EDITED_CLASS,
  PANEL_HISTORY_CLASS,
  PANEL_TOOLTIP_CLASS,
  PANEL_BODY_CLASS,
  PANEL_BUTTON_CLASS,
  PANEL_CLASS,
  PANEL_ERROR_CLASS,
  PANEL_FIELD_CLASS,
  PANEL_FILTERS_CLASS,
  PANEL_ITEM_CLASS,
  PANEL_LIST_CLASS,
  PANEL_META_CLASS,
  PANEL_PIN_NUMBER_CLASS,
  PANEL_PRIMARY_CLASS,
  PANEL_REPLIES_CLASS,
  PANEL_STATE_CLASS,
  PANEL_TEXT_CLASS,
  PANEL_THREAD_CLASS,
  PANEL_TOGGLE_CLASS,
  PANEL_UNLOCATED_CLASS,
  VISUALLY_HIDDEN_CLASS,
} from "./styles";
import type { UiRoot } from "./ui-root";

/** Poll interval while the panel is open and the tab is visible (Req 19.7, assumed). */
export const POLL_INTERVAL_MS = 30_000;

/** Badge text for Unlocated_Feedback (Req 28.1). */
export const UNLOCATED_LABEL = "Unlocated";

export const PANEL_TEXT = {
  region: "Pinpoint feedback",
  listLoading: "Loading feedback…",
  listError: "The feedback for this page could not be loaded.",
  listEmpty: "No feedback on this page yet.",
  startReview: "Start review",
  filteredEmpty: "No feedback matches the active filters.",
  clearFilters: "Clear filters",
  retry: "Retry",
  back: "Back to feedback list",
  threadLoading: "Loading replies…",
  threadError: "The thread could not be loaded.",
  repliesEmpty: "No replies yet.",
  unlocatedNote: "The element for this feedback was not found on this page.",
  reattach: "Reattach to an element",
  replyLabel: "Reply",
  sendReply: "Send reply",
  sendingReply: "Sending reply…",
  replyInvalid: `A reply needs 1 to ${LIMITS.replyBody.max} characters.`,
  replyFailed: "Your reply was not saved.",
  replyPosted: "Reply posted.",
  statusLabel: "Status",
  statusFailed: "The Status change failed.",
  allStatuses: "All statuses",
  allCategories: "All categories",
  allPriorities: "All priorities",
  priorityLabel: "Priority",
  priorityFailed: "The Priority change failed.",
  edit: "Edit",
  save: "Save",
  cancel: "Cancel",
  editInvalid: "Check the text: it needs a title and must stay within the length limits.",
  editReplyInvalid: `A reply needs 1 to ${LIMITS.replyBody.max} characters.`,
  editConfirmTitle: "Save your changes?",
  editConfirmMessage: "The change will be marked as edited and recorded in the revision history.",
  editFailed: "Your change was not saved.",
  editSaved: "Your change was saved.",
  editConflict: "This was changed elsewhere. The latest saved version is shown below.",
  latestVersion: "Latest saved version",
  delete: "Delete",
  deleteFeedbackTitle: "Delete this feedback?",
  deleteReplyTitle: "Delete this reply?",
  deleteFeedbackMessage: "The feedback and its replies will be hidden from the project.",
  deleteReplyMessage: "The reply will be hidden from the thread.",
  feedbackDeleted: "Feedback deleted.",
  replyDeleted: "Reply deleted.",
  feedbackDeleteFailed: "The feedback was not deleted.",
  replyDeleteFailed: "The reply was not deleted.",
  viewHistory: "View history",
  historyTitle: "Revision history",
  historyLoading: "Loading history…",
  historyFailed: "The history could not be loaded.",
  historyClose: "Close",
  current: "Current",
  original: "Original",
  edited: "Edited",
} as const;

/** Markup indicators and controls (annotation-tools Req 9.1, 16.10, 17.1, 17.11, 19.5). */
export const PANEL_MARKUP_TEXT = {
  area: "Area",
  group: (count: number) => `Group · ${count} items`,
  markupEdited: "Markup edited",
  moved: "May have moved",
  editMarkup: "Edit markup",
  items: "Items",
  item: (n: number) => `Item ${n}`,
  reattachItem: (n: number) => `Reattach item ${n}`,
} as const;

/** Reason text for a failed request (Req 29.3). */
export function requestErrorText(kind: ApiErrorKind, detail: string): string {
  switch (kind) {
    case "timeout":
      return "The request timed out.";
    case "network":
      return "Network error. Check your connection.";
    case "unauthorized":
      return "Your session has ended. Sign in again.";
    case "forbidden":
      return "You do not have permission to do this.";
    case "not_found":
      return "This feedback no longer exists.";
    case "rate_limited":
      return "Too many requests. Wait a moment.";
    case "server":
      return "The server could not complete the request.";
    default:
      return detail;
  }
}

/** Readable local date and time; the ISO value stays in the `datetime` attribute. */
function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** The Status, Category and Priority filter values; null means "all". */
export interface PanelFilters {
  status: Status | null;
  category: Category | null;
  priority?: Priority | null;
}

/** Items matching every active filter, in the given order. Unlocated items count like others (Req 28.2). */
export function filterPanelItems(
  items: readonly PanelFeedbackItem[],
  filters: PanelFilters,
): PanelFeedbackItem[] {
  return items.filter(
    (i) =>
      (filters.status === null || i.feedback.status === filters.status) &&
      (filters.category === null || i.feedback.category === filters.category) &&
      (filters.priority == null || i.feedback.priority === filters.priority),
  );
}

export interface InPagePanelOptions {
  api: Pick<
    ApiClient,
    | "getThread"
    | "createReply"
    | "setStatus"
    | "getMyRole"
    | "setPriority"
    | "editFeedback"
    | "deleteFeedback"
    | "editReply"
    | "deleteReply"
    | "getFeedbackHistory"
    | "getReplyHistory"
  >;
  /** Called when the Annotation_Package reports a Review_Mode change (launcher sync). */
  onReviewMode?: (on: boolean) => void;
  /** Overrides POLL_INTERVAL_MS (tests). */
  pollIntervalMs?: number;
}

export interface InPagePanel extends PanelHost {
  readonly kind: "in-page";
}

/** What `initAnnotation` hands the panel when it mounts it into its UiRoot. Package-internal. */
export interface InPagePanelMount {
  ui: UiRoot;
  /** The FeedbackStore load state, for the list loading and error states (Req 29.1, 29.3). */
  loadState(): FeedbackLoadState;
  /** Re-sends the failed list request (Req 29.3). */
  retryList(): void;
  /** Fetches the list again in the background (Req 19.7). */
  refreshList(): void;
  /** The panel saw newer data for a Feedback, such as a Status change (Req 19.7). */
  onFeedbackUpdated(feedback: FeedbackDTO): void;
  // annotation-tools: optional, so a mount without them shows the mvp panel.
  /** The Markup state of a Feedback on this Page, or null for element Feedback without state. */
  markupState?(feedbackId: string): PanelMarkupState | null;
  /** Called whenever any `markupState` result may have changed. */
  onMarkupChange?(cb: () => void): Unsubscribe;
  /** Starts a Markup_Edit (Req 17.1). */
  editMarkup?(feedbackId: string): void;
  /** Starts reattaching one Group_Item; 0 is the Primary_Item (Req 16.12). */
  reattachItem?(feedbackId: string, itemIndex: number): void;
}

/** What the In_Page_Panel shows about a Feedback's Markup (annotation-tools). */
export interface PanelMarkupState {
  /** True when any item has an Area (Req 9.1). */
  readonly area: boolean;
  /** Located flag per item, Primary_Item first; its length is the item count (Req 16.10). */
  readonly located: readonly boolean[];
  /** True when the Area was placed without its Content_Anchors agreeing (Req 19.5). */
  readonly moved: boolean;
  /** Whether "Edit markup" is offered (Req 17.1, 17.12). */
  readonly canEdit: boolean;
  /** Whether Reattach is offered for each item (Req 16.10, 16.12). */
  readonly reattachable: readonly boolean[];
}

type Mounter = (mount: InPagePanelMount) => Unsubscribe;
const mounters = new WeakMap<PanelHost, Mounter>();

/**
 * Mounts `panel` into the UiRoot when it was made by `createInPagePanel`. Returns the unmount
 * function, or null for any other PanelHost. Package-internal; used by `initAnnotation`.
 */
export function mountInPagePanel(panel: PanelHost, mount: InPagePanelMount): Unsubscribe | null {
  const mounter = mounters.get(panel);
  return mounter === undefined ? null : mounter(mount);
}

function callbackSet<T>() {
  const set = new Set<(value: T) => void>();
  return {
    add(cb: (value: T) => void): Unsubscribe {
      set.add(cb);
      return () => void set.delete(cb);
    },
    emit(value: T) {
      for (const cb of [...set]) cb(value);
    },
    get size() {
      return set.size;
    },
  };
}

interface Shared {
  readonly api: InPagePanelOptions["api"];
  readonly interval: number;
  items(): readonly PanelFeedbackItem[];
  selectThread(id: string): void;
  requestReattach(id: string): void;
  canReattach(): boolean;
  requestReviewMode(on: boolean): void;
}

interface View {
  renderList(): void;
  openThread(id: string, fromList: boolean): void;
  feedbackChanged(ev: FeedbackChangeEvent): void;
  destroy(): void;
}

export function createInPagePanel(options: InPagePanelOptions): InPagePanel {
  const threadSelected = callbackSet<string>();
  const reattach = callbackSet<string>();
  const reviewMode = callbackSet<boolean>();
  let items: PanelFeedbackItem[] = [];
  let view: View | null = null;

  const shared: Shared = {
    api: options.api,
    interval: options.pollIntervalMs ?? POLL_INTERVAL_MS,
    items: () => items,
    selectThread: (id) => threadSelected.emit(id),
    requestReattach: (id) => reattach.emit(id),
    // The reattach control appears only once someone handles the request.
    canReattach: () => reattach.size > 0,
    requestReviewMode: (on) => reviewMode.emit(on),
  };

  const panel: InPagePanel = {
    kind: "in-page",
    showFeedbackList(next) {
      items = [...next];
      view?.renderList();
    },
    openThread(feedbackId) {
      view?.openThread(feedbackId, false);
    },
    onThreadSelected: threadSelected.add,
    onReattachRequested: reattach.add,
    onReviewModeRequested: reviewMode.add,
    notifyReviewMode(on) {
      options.onReviewMode?.(on);
    },
    notifyFeedbackChanged(ev) {
      view?.feedbackChanged(ev);
    },
  };

  mounters.set(panel, (mount) => {
    view?.destroy();
    const mine = createView(mount, shared);
    view = mine;
    mine.renderList();
    return () => {
      mine.destroy();
      if (view !== mine) return;
      view = null;
      items = [];
    };
  });
  return panel;
}

/** One open edit form (Feedback or Reply). Its DOM nodes survive list and thread re-renders. */
interface EditSession {
  readonly kind: "feedback" | "reply";
  /** Feedback ID or Reply ID. */
  readonly id: string;
  readonly form: HTMLFormElement;
  readonly field: HTMLTextAreaElement;
  readonly category: HTMLSelectElement | null;
  readonly error: HTMLElement;
  readonly latest: HTMLElement;
  readonly save: HTMLButtonElement;
  /** The Content_Version sent as `expectedVersion`. */
  version: number;
  busy: boolean;
}

type ThreadState = {
  readonly id: string;
  feedback: FeedbackDTO | null;
  replies: ReplyDTO[] | null;
  load: "loading" | "loaded" | "error";
  error: string;
};

function createView(mount: InPagePanelMount, shared: Shared): View {
  const { ui } = mount;
  const { api } = shared;
  const doc = ui.doc;
  const win = doc.defaultView;
  const listeners = new AbortController();
  const signal = { signal: listeners.signal };
  let destroyed = false;
  let expanded = false;
  let role: Role | null = null;
  let roleRequested = false;
  let filters: PanelFilters = { status: null, category: null };
  let thread: ThreadState | null = null;
  // Incremented on every thread open and close, so stale responses are dropped.
  let threadSession = 0;
  let threadRequest = 0;
  let pollTimer: number | undefined;
  let listKey = "";
  let detailsKey = "";
  let repliesKey = "";
  let userId: string | null = null;
  // Feedback deleted from this panel, hidden at once while the list refetch is in flight.
  const hiddenIds = new Set<string>();
  const visibleItems = () => shared.items().filter((i) => !hiddenIds.has(i.feedback.id));
  /** The open edit form, if any. Only one at a time. */
  let edit: EditSession | null = null;
  let priorityPending = false;
  let deletePending = false;

  const on = <K extends keyof HTMLElementEventMap>(
    target: HTMLElement,
    type: K,
    handler: (event: HTMLElementEventMap[K]) => void,
  ) => target.addEventListener(type, handler, signal);

  const button = (text: string, extraClass = "") =>
    el(doc, "button", {
      className: `${PANEL_BUTTON_CLASS}${extraClass === "" ? "" : ` ${extraClass}`}`,
      text,
      attrs: { type: "button" },
    });

  // --- Frame -----------------------------------------------------------------------------------

  const live = el(doc, "p", {
    className: VISUALLY_HIDDEN_CLASS,
    attrs: { role: "status", "aria-live": "polite" },
  });
  // Only the toggle and the open body take pointer events. The section keeps the UiRoot's
  // `pointer-events: none`, so the empty part of its box never blocks host page clicks.
  const toggle = el(doc, "button", {
    className: `${PANEL_TOGGLE_CLASS} ${INTERACTIVE_CLASS}`,
    attrs: { type: "button", "aria-expanded": "false", "aria-controls": "pp-panel-body" },
  });
  const body = el(doc, "div", {
    className: `${PANEL_BODY_CLASS} ${INTERACTIVE_CLASS}`,
    attrs: { id: "pp-panel-body" },
  });
  body.hidden = true;
  const root = el(
    doc,
    "section",
    {
      className: PANEL_CLASS,
      attrs: { "aria-label": PANEL_TEXT.region },
    },
    [toggle, body, live],
  );
  root.hidden = true;

  /** Announces an outcome as a status message without moving focus (Req 29.10). */
  const announce = (text: string) => {
    live.textContent = "";
    live.textContent = text;
  };

  // --- List view -------------------------------------------------------------------------------

  const filterSelect = (id: string, label: string, all: string, values: readonly string[]) => {
    const select = el(
      doc,
      "select",
      { attrs: { id } },
      [all, ...values].map((v, i) =>
        el(doc, "option", { text: v, attrs: { value: i === 0 ? "" : v } }),
      ),
    );
    const field = el(doc, "div", { className: PANEL_FIELD_CLASS }, [
      el(doc, "label", { text: label, attrs: { for: id } }),
      select,
    ]);
    return { select, field };
  };
  const statusFilter = filterSelect(
    "pp-panel-filter-status",
    "Status",
    PANEL_TEXT.allStatuses,
    STATUSES,
  );
  const categoryFilter = filterSelect(
    "pp-panel-filter-category",
    "Category",
    PANEL_TEXT.allCategories,
    CATEGORIES,
  );
  const priorityFilter = filterSelect(
    "pp-panel-filter-priority",
    "Priority",
    PANEL_TEXT.allPriorities,
    PRIORITIES,
  );
  const listContent = el(doc, "div");
  const listView = el(doc, "div", { className: PANEL_THREAD_CLASS }, [
    el(doc, "h2", { text: "Feedback on this page" }),
    el(doc, "div", { className: PANEL_FILTERS_CLASS }, [
      statusFilter.field,
      categoryFilter.field,
      priorityFilter.field,
    ]),
    listContent,
  ]);

  const readFilters = (): PanelFilters => {
    const s = statusFilter.select.value;
    const c = categoryFilter.select.value;
    const p = priorityFilter.select.value;
    return {
      status: (STATUSES as readonly string[]).includes(s) ? (s as Status) : null,
      category: (CATEGORIES as readonly string[]).includes(c) ? (c as Category) : null,
      priority: (PRIORITIES as readonly string[]).includes(p) ? (p as Priority) : null,
    };
  };
  const onFilterChange = () => {
    filters = readFilters();
    renderList();
  };
  on(statusFilter.select, "change", onFilterChange);
  on(categoryFilter.select, "change", onFilterChange);
  on(priorityFilter.select, "change", onFilterChange);

  const badge = (text: string, data: Record<string, string> = {}, extraClass = "") =>
    el(doc, "span", {
      className: `${PANEL_BADGE_CLASS}${extraClass === "" ? "" : ` ${extraClass}`}`,
      text,
      attrs: data,
    });

  /** Priority badge: the name as text; Urgent also carries a non-color glyph (Req 6.7, 6.8). */
  const priorityBadge = (priority: Priority) => {
    const b = badge(priority, { "data-priority": priority });
    if (priority === "Urgent")
      b.prepend(el(doc, "span", { text: "▲ ", attrs: { "aria-hidden": "true" } }));
    return b;
  };

  const markupOf = (id: string): PanelMarkupState | null => mount.markupState?.(id) ?? null;

  /** Text badges, never color alone (annotation-tools Req 9.1, 17.11, 19.5). */
  const markupBadges = (feedback: FeedbackDTO, withEdited: boolean): HTMLElement[] => {
    const markup = markupOf(feedback.id);
    const out: HTMLElement[] = [];
    if (markup?.area === true) out.push(badge(PANEL_MARKUP_TEXT.area, { "data-markup": "area" }));
    if (markup !== null && markup.located.length > 1)
      out.push(badge(PANEL_MARKUP_TEXT.group(markup.located.length), { "data-markup": "group" }));
    if (withEdited && typeof feedback.markupEditedAt === "string")
      out.push(badge(PANEL_MARKUP_TEXT.markupEdited, { "data-markup": "edited" }));
    if (markup?.moved === true)
      out.push(badge(PANEL_MARKUP_TEXT.moved, { "data-markup": "moved" }, PANEL_UNLOCATED_CLASS));
    return out;
  };

  const badgesFor = (feedback: FeedbackDTO, located: boolean, withEdited = true) =>
    el(doc, "span", { className: PANEL_BADGES_CLASS }, [
      badge(feedback.category, { "data-category": feedback.category }),
      badge(feedback.status, { "data-status": feedback.status }),
      priorityBadge(feedback.priority),
      ...(located ? [] : [badge(UNLOCATED_LABEL, {}, PANEL_UNLOCATED_CLASS)]),
      ...markupBadges(feedback, withEdited),
    ]);

  const isEdited = (item: { contentVersion: number }) => item.contentVersion > 1;

  /**
   * The Edited_Marker: text, a tooltip on hover and keyboard focus, and the date of the latest
   * edit as its accessible description (Req 11.1, 11.2).
   */
  const editedMarker = (item: { editedAt: string | null }) => {
    const when = item.editedAt === null ? "" : `Edited ${formatTime(item.editedAt)}`;
    const tipId = `pp-edited-${++markerSeq}`;
    return el(
      doc,
      "span",
      {
        className: PANEL_EDITED_CLASS,
        text: PANEL_TEXT.edited,
        attrs: { tabindex: "0", "data-edited-marker": "", "aria-describedby": tipId },
      },
      [
        el(doc, "span", {
          className: PANEL_TOOLTIP_CLASS,
          text: when === "" ? PANEL_TEXT.edited : when,
          attrs: { id: tipId, role: "tooltip" },
        }),
      ],
    );
  };
  let markerSeq = 0;

  /** An empty or error state: the message and its controls (Req 29.2, 29.3, 29.8). */
  const stateBox = (text: string, controls: HTMLElement[] = [], error = false) =>
    el(
      doc,
      "div",
      { className: error ? `${PANEL_STATE_CLASS} ${PANEL_ERROR_CLASS}` : PANEL_STATE_CLASS },
      [el(doc, "p", { text }), ...controls],
    );

  /** A loading indicator with an accessible name (Req 29.1). */
  const loadingBox = (text: string) =>
    el(doc, "p", {
      className: PANEL_STATE_CLASS,
      text,
      attrs: { role: "status", "aria-label": text },
    });

  const itemButton = (item: PanelFeedbackItem) => {
    const { feedback, pinNumber, located } = item;
    const b = el(
      doc,
      "button",
      { className: PANEL_ITEM_CLASS, attrs: { type: "button", "data-feedback-id": feedback.id } },
      [
        el(doc, "span", { className: PANEL_PIN_NUMBER_CLASS, text: `Pin ${pinNumber}` }),
        el(doc, "strong", { text: feedback.title }),
        badgesFor(feedback, located),
        // A list entry is one button, so its marker is plain text with no focus stop (Req 11.3).
        ...(isEdited(feedback)
          ? [
              el(doc, "span", {
                className: PANEL_META_CLASS,
                text: PANEL_TEXT.edited,
                attrs: { "data-edited-marker": "" },
              }),
            ]
          : []),
      ],
    );
    on(b, "click", () => openThread(feedback.id, true));
    return b;
  };

  function renderToggle(): void {
    const state = mount.loadState();
    // Nothing is shown before a Page is loading, such as while signed out.
    root.hidden = state.kind === "idle";
    const count = visibleItems().length;
    toggle.textContent = state.kind === "loaded" ? `Feedback (${count})` : "Feedback";
    toggle.setAttribute("aria-expanded", String(expanded));
  }

  function renderList(): void {
    if (destroyed) return;
    renderToggle();
    syncThreadFromList();
    const state = mount.loadState();
    const all = visibleItems();
    const active =
      filters.status !== null || filters.category !== null || (filters.priority ?? null) !== null;
    const markup = all.map((i) => markupOf(i.feedback.id));
    const key = JSON.stringify([state, filters, role, all, markup]);
    if (key === listKey) return;
    listKey = key;
    const focusedId = (ui.shadow.activeElement as HTMLElement | null)?.dataset?.feedbackId;

    if (state.kind === "loading" || state.kind === "idle") {
      listContent.replaceChildren(loadingBox(PANEL_TEXT.listLoading));
      return;
    }
    if (state.kind === "error") {
      const retry = button(PANEL_TEXT.retry);
      on(retry, "click", () => mount.retryList());
      const message = `${PANEL_TEXT.listError} ${requestErrorText(state.error, state.message)}`;
      listContent.replaceChildren(stateBox(message, [retry], true));
      announce(message);
      return;
    }
    const shown = filterPanelItems(all, filters);
    if (shown.length === 0) {
      if (active) {
        const clear = button(PANEL_TEXT.clearFilters);
        on(clear, "click", () => {
          statusFilter.select.value = "";
          categoryFilter.select.value = "";
          priorityFilter.select.value = "";
          onFilterChange();
          statusFilter.select.focus();
        });
        listContent.replaceChildren(stateBox(PANEL_TEXT.filteredEmpty, [clear]));
      } else {
        // The next action is adding Feedback, which every Role may do (Req 29.2).
        const controls: HTMLElement[] = [];
        if (role === null || can(role, "feedback.create")) {
          const start = button(PANEL_TEXT.startReview, PANEL_PRIMARY_CLASS);
          on(start, "click", () => shared.requestReviewMode(true));
          controls.push(start);
        }
        listContent.replaceChildren(stateBox(PANEL_TEXT.listEmpty, controls));
      }
      return;
    }
    const list = el(
      doc,
      "ul",
      { className: PANEL_LIST_CLASS },
      shown.map((item) => el(doc, "li", {}, [itemButton(item)])),
    );
    listContent.replaceChildren(list);
    if (focusedId !== undefined) focusItem(focusedId);
  }

  function focusItem(id: string): void {
    for (const node of listContent.querySelectorAll<HTMLButtonElement>(`.${PANEL_ITEM_CLASS}`)) {
      if (node.dataset.feedbackId === id) {
        node.focus();
        return;
      }
    }
  }

  // --- Thread view -----------------------------------------------------------------------------

  const backButton = button(PANEL_TEXT.back);
  const details = el(doc, "div", { className: PANEL_THREAD_CLASS });
  const statusBox = el(doc, "div", { className: PANEL_FIELD_CLASS });
  const statusError = el(doc, "p", { className: PANEL_ERROR_CLASS });
  const priorityBox = el(doc, "div", { className: PANEL_FIELD_CLASS });
  const priorityError = el(doc, "p", { className: PANEL_ERROR_CLASS });
  // Failed deletions and edit-related messages that belong to no single form.
  const actionError = el(doc, "p", { className: PANEL_ERROR_CLASS });
  const replies = el(doc, "div");
  const replyInput = el(doc, "textarea", {
    attrs: {
      id: "pp-panel-reply",
      name: "body",
      rows: "3",
      "aria-describedby": "pp-panel-reply-error",
    },
  });
  const replyError = el(doc, "p", {
    className: PANEL_ERROR_CLASS,
    attrs: { id: "pp-panel-reply-error" },
  });
  const replyRetry = button(PANEL_TEXT.retry);
  replyRetry.hidden = true;
  const replySubmit = el(doc, "button", {
    className: `${PANEL_BUTTON_CLASS} ${PANEL_PRIMARY_CLASS}`,
    text: PANEL_TEXT.sendReply,
    attrs: { type: "submit" },
  });
  const replyForm = el(doc, "form", { className: PANEL_FIELD_CLASS, attrs: { novalidate: "" } }, [
    el(doc, "label", { text: PANEL_TEXT.replyLabel, attrs: { for: "pp-panel-reply" } }),
    replyInput,
    replyError,
    el(doc, "div", { className: PANEL_FILTERS_CLASS }, [replyRetry, replySubmit]),
  ]);
  const threadView = el(doc, "div", { className: PANEL_THREAD_CLASS }, [
    backButton,
    details,
    statusBox,
    statusError,
    priorityBox,
    priorityError,
    actionError,
    el(doc, "h3", { text: "Replies" }),
    replies,
    replyForm,
  ]);
  threadView.hidden = true;
  body.append(listView, threadView);
  let replyPending = false;
  let statusPending = false;

  on(toggle, "click", () => (expanded ? collapse() : expand()));
  on(backButton, "click", () => closeThread());
  on(replyForm, "submit", (event) => {
    event.preventDefault();
    void submitReply();
  });
  on(replyRetry, "click", () => void submitReply());

  const itemFor = (id: string) => visibleItems().find((i) => i.feedback.id === id);

  /** The newest Feedback data the panel has for the open thread. */
  const threadFeedback = (): FeedbackDTO | null =>
    thread === null ? null : (thread.feedback ?? itemFor(thread.id)?.feedback ?? null);

  /** A list update (poll or Status change elsewhere) refreshes the open thread's details. */
  function syncThreadFromList(): void {
    if (thread === null) return;
    const item = itemFor(thread.id);
    if (item !== undefined && thread.feedback !== null && !statusPending && !priorityPending)
      thread.feedback = item.feedback;
    renderThread();
  }

  function renderDetails(feedback: FeedbackDTO | null): void {
    if (thread === null) return;
    const located = itemFor(thread.id)?.located ?? true;
    const reattachable =
      !located && role !== null && can(role, "feedback.reattach") && shared.canReattach();
    const markup = markupOf(thread.id);
    const key = JSON.stringify([feedback, located, reattachable, role, userId, editRev, markup]);
    if (key === detailsKey) return;
    detailsKey = key;
    if (feedback === null) {
      details.replaceChildren(loadingBox(PANEL_TEXT.threadLoading));
      return;
    }
    const heading = el(doc, "h2", {
      text: feedback.title,
      attrs: { id: "pp-panel-thread-title", tabindex: "-1" },
    });
    const meta = el(doc, "p", { className: PANEL_META_CLASS }, [
      doc.createTextNode(`${feedback.authorName} · `),
      el(doc, "time", {
        text: formatTime(feedback.createdAt),
        attrs: { datetime: feedback.createdAt },
      }),
      ...(isEdited(feedback) ? [doc.createTextNode(" · "), editedMarker(feedback)] : []),
    ]);
    const children: Node[] = [heading, meta, badgesFor(feedback, located, false)];
    if (typeof feedback.markupEditedAt === "string") {
      // "Markup edited" with its time (annotation-tools Req 17.11).
      children.push(
        el(doc, "p", { className: PANEL_META_CLASS, attrs: { "data-markup": "edited" } }, [
          doc.createTextNode(`${PANEL_MARKUP_TEXT.markupEdited} · `),
          el(doc, "time", {
            text: formatTime(feedback.markupEditedAt),
            attrs: { datetime: feedback.markupEditedAt },
          }),
        ]),
      );
    }
    if (markup !== null && markup.located.length > 1) {
      // Each Group_Item resolves on its own; unresolved ones say so (annotation-tools Req 16.10).
      children.push(
        el(doc, "h3", { text: PANEL_MARKUP_TEXT.items }),
        el(
          doc,
          "ol",
          { className: PANEL_LIST_CLASS },
          markup.located.map((itemLocated, i) => {
            const parts: HTMLElement[] = [el(doc, "span", { text: PANEL_MARKUP_TEXT.item(i + 1) })];
            if (!itemLocated) {
              parts.push(badge(UNLOCATED_LABEL, {}, PANEL_UNLOCATED_CLASS));
              if (markup.reattachable[i] === true && mount.reattachItem !== undefined) {
                const id = feedback.id;
                const b = button(PANEL_MARKUP_TEXT.reattachItem(i + 1));
                on(b, "click", () => mount.reattachItem?.(id, i));
                parts.push(b);
              }
            }
            return el(doc, "li", { attrs: { "data-item-index": String(i) } }, parts);
          }),
        ),
      );
    }
    if (located && markup?.canEdit === true && mount.editMarkup !== undefined) {
      const id = feedback.id;
      const b = button(PANEL_MARKUP_TEXT.editMarkup);
      on(b, "click", () => mount.editMarkup?.(id));
      children.push(b);
    }
    if (!located) {
      // Req 25.9, 28.1: the element is not on this Page; the thread itself is complete (28.2).
      const note = el(doc, "p", { className: PANEL_META_CLASS, text: PANEL_TEXT.unlocatedNote });
      children.push(note);
      if (reattachable) {
        const id = feedback.id;
        const b = button(PANEL_TEXT.reattach);
        on(b, "click", () => shared.requestReattach(id));
        children.push(b);
      }
    }
    const editingHere = edit !== null && edit.kind === "feedback";
    const actions = itemActions({
      op: "feedback",
      authorId: feedback.authorId,
      edited: isEdited(feedback),
      editing: editingHere,
      label: "feedback",
      itemId: feedback.id,
      onEdit: () =>
        startEdit("feedback", feedback.id, joinFeedbackText(feedback.title, feedback.body), {
          category: feedback.category,
          version: feedback.contentVersion,
        }),
      onDelete: (opener) => deleteFeedbackFlow(feedback, opener),
      onHistory: (opener) =>
        openHistory({
          opener,
          load: () => api.getFeedbackHistory(feedback.id),
        }),
    });
    if (actions !== null) children.push(actions);
    children.push(
      editingHere && edit !== null
        ? edit.form
        : el(doc, "p", { className: PANEL_TEXT_CLASS, text: feedback.body }),
    );
    details.replaceChildren(...children);
  }

  // --- Edit, delete and history controls -------------------------------------------------------

  /** Whether the signed-in User may do `op` on an item written by `authorId` (Req 16.4, 16.6). */
  const allowed = (op: ItemOperation, authorId: string): boolean =>
    role !== null && canOnItem(role, op, userId !== null && authorId === userId);

  interface ActionSpec {
    op: "feedback" | "reply";
    authorId: string;
    edited: boolean;
    editing: boolean;
    label: string;
    itemId: string;
    onEdit(): void;
    onDelete(opener: HTMLElement): void;
    onHistory(opener: HTMLElement): void;
  }

  /** The edit, delete and view history buttons the User may use on one item, or null. */
  function itemActions(spec: ActionSpec): HTMLElement | null {
    const buttons: HTMLElement[] = [];
    const add = (
      text: string,
      aria: string,
      handler: (b: HTMLButtonElement) => void,
      data = "",
    ) => {
      const b = button(text);
      b.setAttribute("aria-label", aria);
      if (data !== "") b.setAttribute(data, spec.itemId);
      on(b, "click", () => handler(b));
      buttons.push(b);
    };
    if (allowed(`${spec.op}.edit`, spec.authorId) && !spec.editing)
      add(PANEL_TEXT.edit, `Edit ${spec.label}`, () => spec.onEdit(), "data-edit-for");
    if (allowed(`${spec.op}.delete`, spec.authorId))
      add(PANEL_TEXT.delete, `Delete ${spec.label}`, (b) => spec.onDelete(b), "data-delete-for");
    if (spec.edited && allowed(`${spec.op}.history`, spec.authorId))
      add(PANEL_TEXT.viewHistory, `View history of ${spec.label}`, (b) => spec.onHistory(b));
    return buttons.length === 0
      ? null
      : el(doc, "div", { className: PANEL_ACTIONS_CLASS }, buttons);
  }

  let editRev = 0;
  let editSeq = 0;
  let activeDialog: ConfirmDialog | null = null;
  let closeHistory: (() => void) | null = null;

  const invalidateThread = () => {
    detailsKey = "";
    repliesKey = "";
    editRev++;
  };

  function discardEdit(): void {
    if (edit === null) return;
    edit = null;
    invalidateThread();
  }

  interface StartOptions {
    category?: Category;
    version: number;
  }

  function startEdit(kind: "feedback" | "reply", id: string, text: string, o: StartOptions): void {
    if (thread === null) return;
    const fieldId = `pp-panel-edit-${++editSeq}`;
    const field = el(doc, "textarea", {
      attrs: {
        id: fieldId,
        name: "body",
        rows: kind === "feedback" ? "5" : "3",
        "aria-describedby": `${fieldId}-error`,
      },
    });
    field.value = text;
    let categorySelect: HTMLSelectElement | null = null;
    const fields: Node[] = [
      el(doc, "label", {
        text: kind === "feedback" ? "Edit feedback" : "Edit reply",
        attrs: { for: fieldId },
      }),
      field,
    ];
    if (o.category !== undefined) {
      const select = el(
        doc,
        "select",
        { attrs: { id: `${fieldId}-category` } },
        CATEGORIES.map((c) => el(doc, "option", { text: c, attrs: { value: c } })),
      );
      select.value = o.category;
      categorySelect = select;
      fields.push(
        el(doc, "label", { text: "Category", attrs: { for: `${fieldId}-category` } }),
        select,
      );
    }
    const error = el(doc, "p", { className: PANEL_ERROR_CLASS, attrs: { id: `${fieldId}-error` } });
    const latest = el(doc, "div", {
      className: PANEL_THREAD_CLASS,
      attrs: { "data-edit-latest": "" },
    });
    latest.hidden = true;
    const save = el(doc, "button", {
      className: `${PANEL_BUTTON_CLASS} ${PANEL_PRIMARY_CLASS}`,
      text: PANEL_TEXT.save,
      attrs: { type: "submit" },
    });
    const cancelButton = button(PANEL_TEXT.cancel);
    const form = el(
      doc,
      "form",
      { className: PANEL_FIELD_CLASS, attrs: { novalidate: "", "data-edit-form": kind } },
      [
        ...fields,
        error,
        latest,
        el(doc, "div", { className: PANEL_ACTIONS_CLASS }, [save, cancelButton]),
      ],
    );
    const session: EditSession = {
      kind,
      id,
      form,
      field,
      category: categorySelect,
      error,
      latest,
      save,
      version: o.version,
      busy: false,
    };
    on(form, "submit", (event) => {
      event.preventDefault();
      void submitEdit(session);
    });
    on(cancelButton, "click", () => cancelEdit(session));
    on(form, "keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      cancelEdit(session);
    });
    discardEdit();
    edit = session;
    invalidateThread();
    renderThread();
    field.focus();
  }

  function cancelEdit(session: EditSession): void {
    if (edit !== session || session.busy) return;
    edit = null;
    invalidateThread();
    renderThread();
    focusControl(`[data-edit-for="${session.id}"]`);
  }

  function focusControl(selector: string): void {
    threadView.querySelector<HTMLElement>(selector)?.focus();
  }

  /** Shows the item as the server has it now, beside the form (Req 9.12). */
  function showLatest(session: EditSession, text: string): void {
    session.latest.hidden = false;
    session.latest.replaceChildren(
      el(doc, "p", { className: PANEL_META_CLASS, text: PANEL_TEXT.latestVersion }),
      el(doc, "p", { className: PANEL_TEXT_CLASS, text }),
    );
  }

  async function submitEdit(session: EditSession): Promise<void> {
    if (thread === null || edit !== session || session.busy) return;
    const feedbackId = thread.id;
    const threadAtStart = threadSession;
    const { field } = session;
    const invalid = (message: string) => {
      session.error.textContent = message;
      field.setAttribute("aria-invalid", "true");
      field.focus();
    };
    session.error.textContent = "";
    field.removeAttribute("aria-invalid");

    let send: () => Promise<EditResult<FeedbackDTO | ReplyDTO>>;
    if (session.kind === "feedback") {
      const { title, body } = splitFeedbackText(field.value);
      const parsed = ContentEditInput.safeParse({
        title,
        body,
        category: session.category?.value,
        expectedVersion: session.version,
      });
      if (!parsed.success) return invalid(PANEL_TEXT.editInvalid);
      send = () => api.editFeedback(feedbackId, parsed.data);
    } else {
      const parsed = EditReplyInput.safeParse({
        body: field.value,
        expectedVersion: session.version,
      });
      if (!parsed.success) return invalid(PANEL_TEXT.editReplyInvalid);
      send = () => api.editReply(feedbackId, session.id, parsed.data);
    }

    // Edit_Confirmation first; nothing is sent until the author confirms (Req 9.3, 16.6).
    session.busy = true;
    session.save.disabled = true;
    const dialog = openConfirm(ui, {
      title: PANEL_TEXT.editConfirmTitle,
      message: PANEL_TEXT.editConfirmMessage,
      confirmLabel: PANEL_TEXT.save,
      returnFocus: session.save,
    });
    activeDialog = dialog;
    const confirmed = await dialog.result;
    if (!confirmed) {
      // Cancel and Escape: keep the form open and put focus on the save button (Req 9.6).
      if (activeDialog === dialog) activeDialog = null;
      session.busy = false;
      session.save.disabled = false;
      if (!destroyed) session.save.focus();
      return;
    }
    let result: EditResult<FeedbackDTO | ReplyDTO>;
    try {
      result = await send();
    } catch (e) {
      result = { ok: false, kind: "network", message: e instanceof Error ? e.message : String(e) };
    }
    dialog.settle();
    if (activeDialog === dialog) activeDialog = null;
    if (destroyed) return;
    session.busy = false;
    session.save.disabled = false;
    if (edit !== session || thread === null || threadAtStart !== threadSession) return;

    if (result.ok) {
      edit = null;
      invalidateThread();
      if (session.kind === "feedback") {
        const saved = result.data as FeedbackDTO;
        thread.feedback = saved;
        mount.onFeedbackUpdated(saved);
      } else if (thread.replies !== null) {
        const saved = result.data as ReplyDTO;
        thread.replies = thread.replies.map((r) => (r.id === saved.id ? saved : r));
      }
      renderThread();
      announce(PANEL_TEXT.editSaved);
      focusControl(`[data-edit-for="${session.id}"]`);
      void loadThread(true);
      return;
    }
    if (result.kind === "version_conflict") {
      // Keep the entered text, show the latest content, and edit against that version (Req 9.12).
      const current = result.current;
      session.version = current.contentVersion;
      session.error.textContent = PANEL_TEXT.editConflict;
      showLatest(
        session,
        "title" in current ? joinFeedbackText(current.title, current.body) : current.body,
      );
      announce(PANEL_TEXT.editConflict);
      return;
    }
    // Any other failure: keep the form and the entered values (Req 9.13).
    const message = `${PANEL_TEXT.editFailed} ${requestErrorText(result.kind, result.message)}`;
    session.error.textContent = message;
    announce(message);
  }

  /** Delete_Confirmation, then the request. One confirmation sends at most one request (Req 13.13). */
  async function confirmDelete(spec: {
    title: string;
    message: string;
    opener: HTMLElement;
    send: () => Promise<ApiResult<void>>;
    failed: string;
    succeeded: () => void;
  }): Promise<void> {
    if (deletePending || activeDialog !== null) return;
    const session = threadSession;
    const dialog = openConfirm(ui, {
      title: spec.title,
      message: spec.message,
      confirmLabel: PANEL_TEXT.delete,
      destructive: true,
      returnFocus: spec.opener,
    });
    activeDialog = dialog;
    const confirmed = await dialog.result;
    if (!confirmed) {
      if (activeDialog === dialog) activeDialog = null;
      return;
    }
    deletePending = true;
    actionError.textContent = "";
    let result: ApiResult<void>;
    try {
      result = await spec.send();
    } catch (e) {
      result = { ok: false, kind: "network", message: e instanceof Error ? e.message : String(e) };
    }
    dialog.settle();
    if (activeDialog === dialog) activeDialog = null;
    deletePending = false;
    if (destroyed) return;
    if (result.ok) {
      spec.succeeded();
      return;
    }
    if (session !== threadSession) return;
    const message = `${spec.failed} ${requestErrorText(result.kind, result.message)}`;
    actionError.textContent = message;
    announce(message);
  }

  function deleteFeedbackFlow(feedback: FeedbackDTO, opener: HTMLElement): void {
    void confirmDelete({
      title: PANEL_TEXT.deleteFeedbackTitle,
      message: `${feedback.title}\n${PANEL_TEXT.deleteFeedbackMessage}`,
      opener,
      send: () => api.deleteFeedback(feedback.id),
      failed: PANEL_TEXT.feedbackDeleteFailed,
      succeeded: () => {
        hiddenIds.add(feedback.id);
        if (thread?.id === feedback.id) closeThread();
        else renderList();
        announce(PANEL_TEXT.feedbackDeleted);
        // The refetch drops the Pin and the list entry the server no longer returns.
        mount.refreshList();
      },
    });
  }

  function deleteReplyFlow(r: ReplyDTO, opener: HTMLElement): void {
    if (thread === null) return;
    const feedbackId = thread.id;
    const preview = Array.from(r.body).slice(0, 80).join("");
    void confirmDelete({
      title: PANEL_TEXT.deleteReplyTitle,
      message: `${preview}${preview.length < r.body.length ? "…" : ""}\n${PANEL_TEXT.deleteReplyMessage}`,
      opener,
      send: () => api.deleteReply(feedbackId, r.id),
      failed: PANEL_TEXT.replyDeleteFailed,
      succeeded: () => {
        if (thread === null || thread.id !== feedbackId) return;
        if (edit?.kind === "reply" && edit.id === r.id) edit = null;
        if (thread.replies !== null) thread.replies = thread.replies.filter((x) => x.id !== r.id);
        invalidateThread();
        renderThread();
        announce(PANEL_TEXT.replyDeleted);
        void loadThread(true);
      },
    });
  }

  /** The history dialog (History_Viewer): every Revision newest first, as plain text (Req 12.9). */
  function openHistory(spec: {
    opener: HTMLElement;
    load: () => Promise<ApiResult<RevisionDTO[]>>;
  }): void {
    closeHistory?.();
    const id = `pp-history-${++editSeq}`;
    const content = el(doc, "div", { attrs: { "aria-live": "polite" } }, [
      loadingBox(PANEL_TEXT.historyLoading),
    ]);
    const closeButton = el(doc, "button", {
      text: PANEL_TEXT.historyClose,
      attrs: { type: "button", "data-role": "cancel" },
    });
    const dialog = el(
      doc,
      "div",
      {
        className: CONFIRM_CLASS,
        attrs: {
          role: "dialog",
          "aria-modal": "true",
          "aria-labelledby": `${id}-title`,
          tabindex: "-1",
        },
      },
      [
        el(doc, "h2", { text: PANEL_TEXT.historyTitle, attrs: { id: `${id}-title` } }),
        content,
        el(doc, "div", { className: CONFIRM_ACTIONS_CLASS }, [closeButton]),
      ],
    );
    const backdrop = el(
      doc,
      "div",
      { className: `${CONFIRM_BACKDROP_CLASS} ${INTERACTIVE_CLASS}` },
      [dialog],
    );
    ui.shadow.appendChild(backdrop);
    const view = doc.defaultView!;
    const keys = new AbortController();
    let open = true;
    const close = () => {
      if (!open) return;
      open = false;
      keys.abort();
      backdrop.remove();
      if (closeHistory === close) closeHistory = null;
      if (spec.opener.isConnected) spec.opener.focus({ preventScroll: true });
    };
    closeHistory = close;
    view.addEventListener(
      "keydown",
      (event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopImmediatePropagation();
          close();
        } else if (event.key === "Tab") {
          // The close button is the only control.
          event.preventDefault();
          closeButton.focus({ preventScroll: true });
        }
      },
      { capture: true, signal: keys.signal },
    );
    closeButton.addEventListener("click", close);
    closeButton.focus({ preventScroll: true });

    void (async () => {
      let result: ApiResult<RevisionDTO[]>;
      try {
        result = await spec.load();
      } catch (e) {
        result = {
          ok: false,
          kind: "network",
          message: e instanceof Error ? e.message : String(e),
        };
      }
      if (!open || destroyed) return;
      if (!result.ok) {
        content.replaceChildren(
          stateBox(
            `${PANEL_TEXT.historyFailed} ${requestErrorText(result.kind, result.message)}`,
            [],
            true,
          ),
        );
        return;
      }
      const revisions = [...result.data].sort((a, b) => b.version - a.version);
      const newest = revisions[0]?.version;
      content.replaceChildren(
        el(
          doc,
          "ol",
          { className: PANEL_HISTORY_CLASS },
          revisions.map((rev) => {
            const labels = [
              ...(rev.version === newest ? [PANEL_TEXT.current] : []),
              ...(rev.version === 1 ? [PANEL_TEXT.original] : []),
            ];
            const head = [`Version ${rev.version}`, ...labels].join(" · ");
            return el(doc, "li", { attrs: { "data-version": String(rev.version) } }, [
              el(doc, "p", { className: PANEL_META_CLASS, text: head }),
              el(doc, "p", { className: PANEL_META_CLASS }, [
                doc.createTextNode(`${rev.editorName} · `),
                el(doc, "time", {
                  text: formatTime(rev.savedAt),
                  attrs: { datetime: rev.savedAt },
                }),
              ]),
              ...(rev.title !== undefined
                ? [el(doc, "p", { className: PANEL_TEXT_CLASS, text: rev.title })]
                : []),
              ...(rev.category !== undefined
                ? [el(doc, "p", { className: PANEL_META_CLASS, text: rev.category })]
                : []),
              el(doc, "p", { className: PANEL_TEXT_CLASS, text: rev.body }),
            ]);
          }),
        ),
      );
    })();
  }

  // --- Priority --------------------------------------------------------------------------------

  function renderPriority(feedback: FeedbackDTO | null): void {
    if (priorityPending) return;
    if (feedback === null) {
      priorityBox.replaceChildren();
      return;
    }
    if (!allowed("feedback.priority", feedback.authorId)) {
      priorityBox.replaceChildren(
        el(doc, "p", {
          className: PANEL_META_CLASS,
          text: `${PANEL_TEXT.priorityLabel}: ${feedback.priority}`,
        }),
      );
      return;
    }
    const current = priorityBox.querySelector("select");
    if (current !== null && current.dataset.feedbackId === feedback.id) {
      current.value = feedback.priority;
      return;
    }
    const options = SELECTABLE_PRIORITIES.map((p) =>
      el(doc, "option", { text: p, attrs: { value: p } }),
    );
    // A Feedback without a Priority shows None, which cannot be chosen again (Req 5.3).
    if (feedback.priority === "None")
      options.unshift(el(doc, "option", { text: "None", attrs: { value: "None", disabled: "" } }));
    const select = el(
      doc,
      "select",
      { attrs: { id: "pp-panel-priority", "data-feedback-id": feedback.id } },
      options,
    );
    select.value = feedback.priority;
    on(select, "change", () => void changePriority(select));
    priorityBox.replaceChildren(
      el(doc, "label", { text: PANEL_TEXT.priorityLabel, attrs: { for: "pp-panel-priority" } }),
      select,
    );
  }

  async function changePriority(select: HTMLSelectElement): Promise<void> {
    const feedback = threadFeedback();
    if (thread === null || feedback === null || priorityPending) return;
    const next = select.value as SelectablePriority;
    const previous = feedback.priority;
    if (next === previous) return;
    const session = threadSession;
    priorityPending = true;
    select.disabled = true;
    priorityError.textContent = "";
    let result: ApiResult<FeedbackDTO>;
    try {
      result = await api.setPriority(feedback.id, next);
    } catch (e) {
      result = { ok: false, kind: "network", message: e instanceof Error ? e.message : String(e) };
    }
    if (destroyed) return;
    priorityPending = false;
    select.disabled = false;
    if (session !== threadSession || thread === null) return;
    if (result.ok) {
      thread.feedback = result.data;
      mount.onFeedbackUpdated(result.data);
      announce(`Priority changed to ${result.data.priority}.`);
    } else {
      // Show the saved Priority again and say why (Req 6.6).
      select.value = previous;
      const message = `${PANEL_TEXT.priorityFailed} ${requestErrorText(result.kind, result.message)}`;
      priorityError.textContent = message;
      announce(message);
    }
    renderThread();
  }

  function renderStatus(feedback: FeedbackDTO | null): void {
    if (statusPending) return;
    if (feedback === null) {
      statusBox.replaceChildren();
      return;
    }
    if (role === null || !can(role, "feedback.status")) {
      // Read-only Status for Reviewers and while the Role is unknown (Req 20.6, 27.5).
      statusBox.replaceChildren(
        el(doc, "p", {
          className: PANEL_META_CLASS,
          text: `${PANEL_TEXT.statusLabel}: ${feedback.status}`,
        }),
      );
      return;
    }
    const current = statusBox.querySelector("select");
    if (current !== null && current.dataset.feedbackId === feedback.id) {
      current.value = feedback.status;
      return;
    }
    const select = el(
      doc,
      "select",
      { attrs: { id: "pp-panel-status", "data-feedback-id": feedback.id } },
      STATUSES.map((s) => el(doc, "option", { text: s, attrs: { value: s } })),
    );
    select.value = feedback.status;
    on(select, "change", () => void changeStatus(select));
    statusBox.replaceChildren(
      el(doc, "label", { text: PANEL_TEXT.statusLabel, attrs: { for: "pp-panel-status" } }),
      select,
    );
  }

  function renderReplies(): void {
    if (thread === null) return;
    if (thread.load === "error") {
      repliesKey = "";
      const retry = button(PANEL_TEXT.retry);
      on(retry, "click", () => void loadThread(false));
      replies.replaceChildren(stateBox(`${PANEL_TEXT.threadError} ${thread.error}`, [retry], true));
      return;
    }
    if (thread.replies === null) {
      repliesKey = "";
      replies.replaceChildren(loadingBox(PANEL_TEXT.threadLoading));
      return;
    }
    if (thread.replies.length === 0) {
      repliesKey = "";
      // The Reply composer below is the next action (Req 29.2).
      replies.replaceChildren(stateBox(PANEL_TEXT.repliesEmpty));
      return;
    }
    const key = JSON.stringify([thread.replies, role, userId, editRev]);
    if (key === repliesKey) return;
    repliesKey = key;
    replies.replaceChildren(
      el(
        doc,
        "ol",
        { className: PANEL_REPLIES_CLASS },
        thread.replies.map((r) => {
          const editingHere = edit !== null && edit.kind === "reply" && edit.id === r.id;
          const actions = itemActions({
            op: "reply",
            authorId: r.authorId,
            edited: isEdited(r),
            editing: editingHere,
            label: `reply from ${r.authorName}`,
            itemId: r.id,
            onEdit: () => startEdit("reply", r.id, r.body, { version: r.contentVersion }),
            onDelete: (opener) => deleteReplyFlow(r, opener),
            onHistory: (opener) => {
              const feedbackId = thread?.id;
              if (feedbackId === undefined) return;
              openHistory({
                opener,
                load: () => api.getReplyHistory(feedbackId, r.id),
              });
            },
          });
          return el(doc, "li", { attrs: { "data-reply-id": r.id } }, [
            el(doc, "p", { className: PANEL_META_CLASS }, [
              doc.createTextNode(`${r.authorName} · `),
              el(doc, "time", { text: formatTime(r.createdAt), attrs: { datetime: r.createdAt } }),
              ...(isEdited(r) ? [doc.createTextNode(" · "), editedMarker(r)] : []),
            ]),
            ...(actions === null ? [] : [actions]),
            editingHere && edit !== null
              ? edit.form
              : el(doc, "p", { className: PANEL_TEXT_CLASS, text: r.body }),
          ]);
        }),
      ),
    );
  }

  function renderThread(): void {
    if (destroyed || thread === null) return;
    const feedback = threadFeedback();
    renderDetails(feedback);
    renderStatus(feedback);
    renderPriority(feedback);
    renderReplies();
    replyForm.hidden = role === null || !can(role, "reply.create");
  }

  async function loadThread(silent: boolean): Promise<void> {
    if (thread === null) return;
    const session = threadSession;
    const mine = ++threadRequest;
    const current = thread;
    if (!silent) {
      current.load = "loading";
      current.replies = null;
      renderThread();
    }
    let result: ApiResult<ThreadDTO>;
    try {
      result = await api.getThread(current.id);
    } catch (e) {
      result = { ok: false, kind: "network", message: e instanceof Error ? e.message : String(e) };
    }
    if (destroyed || session !== threadSession || mine !== threadRequest) return;
    if (result.ok) {
      const previous = threadFeedback();
      current.feedback = result.data.feedback;
      current.replies = [...result.data.replies].sort(comparePinOrder);
      current.load = "loaded";
      current.error = "";
      if (previous !== null && previous.status !== result.data.feedback.status)
        mount.onFeedbackUpdated(result.data.feedback);
    } else if (!silent || current.replies === null) {
      current.load = "error";
      current.error = requestErrorText(result.kind, result.message);
      announce(`${PANEL_TEXT.threadError} ${current.error}`);
    }
    renderThread();
  }

  async function changeStatus(select: HTMLSelectElement): Promise<void> {
    const feedback = threadFeedback();
    if (thread === null || feedback === null || statusPending) return;
    const next = select.value as Status;
    const previous = feedback.status;
    if (next === previous) return;
    const session = threadSession;
    statusPending = true;
    select.disabled = true;
    statusError.textContent = "";
    let result: ApiResult<FeedbackDTO>;
    try {
      result = await api.setStatus(feedback.id, next);
    } catch (e) {
      result = { ok: false, kind: "network", message: e instanceof Error ? e.message : String(e) };
    }
    if (destroyed) return;
    statusPending = false;
    select.disabled = false;
    if (session !== threadSession || thread === null) return;
    if (result.ok) {
      thread.feedback = result.data;
      mount.onFeedbackUpdated(result.data);
      announce(`Status changed to ${result.data.status}.`);
    } else {
      // Show the saved Status again and say why (Req 20.9, 29.3).
      select.value = previous;
      const message = `${PANEL_TEXT.statusFailed} ${requestErrorText(result.kind, result.message)}`;
      statusError.textContent = message;
      announce(message);
    }
    renderThread();
  }

  async function submitReply(): Promise<void> {
    if (thread === null || replyPending) return;
    const parsed = ReplyBodySchema.safeParse(replyInput.value);
    if (!parsed.success) {
      replyError.textContent = PANEL_TEXT.replyInvalid;
      replyInput.setAttribute("aria-invalid", "true");
      replyRetry.hidden = true;
      replyInput.focus();
      return;
    }
    const session = threadSession;
    const id = thread.id;
    replyPending = true;
    replySubmit.disabled = true;
    replyRetry.hidden = true;
    replyInput.removeAttribute("aria-invalid");
    replyError.textContent = "";
    replySubmit.textContent = PANEL_TEXT.sendingReply;
    let result: ApiResult<ReplyDTO>;
    try {
      result = await api.createReply(id, parsed.data);
    } catch (e) {
      result = { ok: false, kind: "network", message: e instanceof Error ? e.message : String(e) };
    }
    if (destroyed) return;
    replyPending = false;
    replySubmit.disabled = false;
    replySubmit.textContent = PANEL_TEXT.sendReply;
    if (session !== threadSession) return;
    if (result.ok) {
      // Clear the input and show the thread as the API now has it (Req 19.5).
      replyInput.value = "";
      announce(PANEL_TEXT.replyPosted);
      void loadThread(true);
      return;
    }
    // Keep the text, add nothing, say why and offer a retry (Req 19.6, 29.3).
    const message = `${PANEL_TEXT.replyFailed} ${requestErrorText(result.kind, result.message)}`;
    replyError.textContent = message;
    replyRetry.hidden = false;
    announce(message);
  }

  function resetReplyForm(): void {
    replyInput.value = "";
    replyInput.removeAttribute("aria-invalid");
    replyError.textContent = "";
    replyRetry.hidden = true;
    statusError.textContent = "";
    priorityError.textContent = "";
    actionError.textContent = "";
    discardEdit();
    closeHistory?.();
  }

  function openThread(id: string, fromList: boolean): void {
    if (destroyed) return;
    expand();
    if (thread?.id !== id) {
      threadSession++;
      resetReplyForm();
      thread = { id, feedback: null, replies: null, load: "loading", error: "" };
      detailsKey = "";
      repliesKey = "";
      statusBox.replaceChildren();
      priorityBox.replaceChildren();
    }
    listView.hidden = true;
    threadView.hidden = false;
    void loadThread(false);
    details.querySelector<HTMLElement>("#pp-panel-thread-title")?.focus();
    if (fromList) shared.selectThread(id);
  }

  function closeThread(): void {
    if (thread === null) return;
    const id = thread.id;
    threadSession++;
    thread = null;
    detailsKey = "";
    repliesKey = "";
    resetReplyForm();
    threadView.hidden = true;
    listView.hidden = false;
    listKey = "";
    renderList();
    focusItem(id);
  }

  // --- Open, close, Role and polling ----------------------------------------------------------

  function ensureRole(): void {
    if (role !== null || roleRequested) return;
    roleRequested = true;
    void api.getMyRole().then(
      (result) => {
        if (destroyed) return;
        if (result.ok) {
          role = result.data.role;
          userId = result.data.userId;
        } else roleRequested = false; // asked again on the next open
        renderList();
        renderThread();
      },
      () => {
        roleRequested = false;
      },
    );
  }

  const isVisible = () => doc.visibilityState === "visible";

  function stopPolling(): void {
    if (pollTimer !== undefined) win?.clearTimeout(pollTimer);
    pollTimer = undefined;
  }

  /** Polls every interval while the panel is open and the tab is visible (Req 19.7). */
  function schedulePoll(): void {
    stopPolling();
    if (destroyed || !expanded || win === null || !isVisible()) return;
    pollTimer = win.setTimeout(poll, shared.interval);
  }

  function poll(): void {
    pollTimer = undefined;
    if (destroyed || !expanded || !isVisible()) return;
    mount.refreshList();
    if (thread !== null) void loadThread(true);
    schedulePoll();
  }

  doc.addEventListener("visibilitychange", schedulePoll, signal);

  function expand(): void {
    if (expanded) return;
    expanded = true;
    body.hidden = false;
    renderToggle();
    ensureRole();
    schedulePoll();
  }

  function collapse(): void {
    if (!expanded) return;
    expanded = false;
    body.hidden = true;
    renderToggle();
    stopPolling();
  }

  ui.shadow.appendChild(root);
  // Moved, per-item and edit state changes with the page, not with the list (annotation-tools).
  const unsubscribeMarkup = mount.onMarkupChange?.(() => renderList());

  return {
    renderList,
    openThread,
    feedbackChanged(ev) {
      if (thread !== null && ev.feedbackId === thread.id && ev.kind !== "created")
        void loadThread(true);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      activeDialog?.settle();
      closeHistory?.();
      unsubscribeMarkup?.();
      stopPolling();
      listeners.abort();
      thread = null;
      threadSession++;
      root.remove();
    },
  };
}
