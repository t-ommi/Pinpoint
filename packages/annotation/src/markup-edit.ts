// MarkupEditFlow: edits the Markup and Group_Items of a submitted Feedback item (annotation-tools
// Req 17.1 to 17.8, 17.12, 19.8; design "MarkupEditFlow and ConflictDialog").
//
// Entry. `canEdit(id)` holds only when the DTO has `canEditMarkup`, a Markup_Version, at least one
// located item, and the ApiClient has `patchMarkup` (Req 17.1, 17.12). The In_Page_Panel and the
// PanelHost `onMarkupEditRequested` call `start(id)`.
//
// Start. `start(id)` enters `editMarkup(id)` and calls the injected `hide(id)`, so the integration
// leaves that Feedback out of the entries it passes to the AreaHighlightRenderer and the
// PinRenderer (Req 17.2). Each located item's stored Area is placed with `placeAreaOn` and loaded
// relative to its Reference element: the polygons as the MarkupDraft `base`, the Arrows as draft
// Arrows. The first located item is loaded into the draft and the matching tool is activated:
// Area_Tool with a painted shape, Arrow_Tool with Arrows only, Element_Tool otherwise. Undo then
// covers only changes made in this edit (Req 17.3).
//
// Items. Every stored item is listed with Edit and Remove; the other located items are drawn as
// numbered outlines on the PaintLayer. Edit loads another item into the draft, keeping the
// current one's Markup in the list. Done with several items (or with the Group toggle on) returns
// the current item to the list; Done with no item open turns the draft's Markup into a new item,
// and an Element_Tool selection with no item open adds an element item (Req 17.5). An Element_Tool
// selection with an item open replaces that item's Anchor and clears its Markup (Req 17.4).
// Removing the Primary_Item makes the next item the Primary_Item; the last item cannot be removed.
// Unresolved items are sent as stored and cannot be edited here; they use Reattach (Req 17.12).
//
// Save. Save (or Done with one item) runs the AreaBuilder for every located item with Markup, so
// the Area, the Reference_Anchor and any Content_Anchors are generated again (Req 17.6, 19.8), and
// sends one `patchMarkup` with the full `anchor`, `area` and `group` (`null` for one item) and the
// Markup_Version read at start. Success applies the DTO to the store, calls
// `notifyMarkupEdited` and returns Review_Mode to `select`. A refusal or a failed request keeps
// the draft open with the message shown (Req 17.8). A 409 with `current` opens the ConflictDialog
// through the same `MarkupConflictPort` as the reattach flow (Req 20.9 to 20.11).
//
// Cancel. `cancel()` (the ToolController `EditPort`, used by the Escape order) discards the draft
// with no request and calls `show(id)`, so the stored Markup renders again (Req 17.7). Leaving
// `editMarkup` any other way (Review_Mode off, another mode) does the same through `sync()`.
//
// Listeners sit on the flow's own elements and share one AbortController (Req 12.2). Text reaches
// the DOM through `textContent` only.
import type { Anchor, AreaV1, FeedbackDTO, GroupItemV1, Result } from "@pinpoint/shared";
import { generateAnchor, type Point, type Rect } from "./anchor-generator";
import { build, type AreaBuilderEnv, type BuildResult } from "./area/area-builder";
import { domRectOf, layerOf } from "./area/reference";
import { el } from "./dom";
import type { FeedbackStore, FeedbackStoreGroupItem } from "./feedback-store";
import type { ApiClient, ApiResult, MarkupPatch, PanelHost } from "./hosts";
import { SELECTION_ERROR_MESSAGE, type Notice } from "./notice";
import type {
  AddArrowInput,
  BaseShape,
  DraftSnapshot,
  LayerKey,
  MarkupDraft,
} from "./paint/markup-draft";
import type { GroupOutline, LayerRect } from "./paint/paint-layer";
import { REATTACH_TIMEOUT_MS, withTimeout, type MarkupConflictPort } from "./reattach";
import { placeArea, placeAreaOn, type Placement } from "./render/markup-resolver";
import type { ReviewModeController } from "./review-mode";
import { ARROW_LIST_CLASS, TOOLBAR_PROMPT_CLASS, TOOLBAR_ROW_CLASS } from "./styles";
import { DONE_MESSAGES } from "./tools/area-done";
import type { DoneContext, EditPort } from "./tools/tool-controller";
import type { SelectionTool } from "./tools/tool-model";
import type { UiRoot } from "./ui-root";

export const EDIT_TEXT = {
  heading: (title: string) => `Editing markup of "${title}".`,
  started: (title: string) =>
    `Editing markup of "${title}". Change the markup, then choose Save, or press Escape to cancel.`,
  saved: "Markup saved.",
  cancelled: "Markup edit cancelled.",
  saving: "Saving markup.",
  failed: (message: string) =>
    `Markup not saved. ${message} Try again or cancel.`.replace(/\s+/g, " "),
  /** Prefix for a refusal of one item of several. */
  itemRefused: (itemNumber: number, message: string) => `Item ${itemNumber}: ${message}`,
  itemUnlocated: "This item is not on the page. Use Reattach for it.",
  lastItem: "Feedback needs at least one item. Select an element to replace it instead.",
  unavailable: "This feedback changed and cannot be edited this way.",
  editing: (itemNumber: number) => `Editing item ${itemNumber}.`,
  kept: (itemNumber: number) => `Item ${itemNumber} kept. Choose Save to send the markup.`,
  added: (itemNumber: number) => `Item ${itemNumber} added.`,
  removed: (itemNumber: number) => `Item ${itemNumber} removed.`,
  replaced: (itemNumber: number) => `Item ${itemNumber} now points at the selected element.`,
} as const;

export type EditItemKind = "element" | "area" | "arrow" | "empty" | "unlocated";

export const EDIT_ITEM_LABELS: Readonly<Record<EditItemKind, string>> = {
  element: "Element",
  area: "Area",
  arrow: "Arrow",
  empty: "No markup",
  unlocated: "Unlocated",
};

/** One item of the edit, as the list shows it. Index 0 is the Primary_Item. */
export interface MarkupEditItemView {
  readonly kind: EditItemKind;
  /** The item's Anchor; null for Markup added in this edit, whose Anchor is built on save. */
  readonly anchor: Anchor | null;
  /** The element the item is on, or null for an unresolved item. */
  readonly target: Element | null;
}

/** What a `save()` call ended with. */
export type SaveOutcome =
  | "saved"
  /** The AreaBuilder refused an item; the draft stays open with the message. */
  | "refused"
  /** The request failed; the draft stays open with the message (Req 17.8). */
  | "failed"
  /** A 409 opened the ConflictDialog. */
  | "conflict";

export interface MarkupEditFlowOptions {
  ui: UiRoot;
  /** Container for the item list and the Save and Cancel controls (`ToolSwitcher.groupSlot`). */
  slot?: HTMLElement;
  api: Pick<ApiClient, "patchMarkup">;
  panel: Pick<PanelHost, "notifyMarkupEdited">;
  /** A store created with `markup: true`. */
  store: FeedbackStore<Element>;
  reviewMode: ReviewModeController;
  /** The one MarkupDraft the ToolController owns. */
  draft: MarkupDraft;
  notice: Pick<Notice, "show" | "hide">;
  isExcluded: (node: Node) => boolean;
  /**
   * Hides the stored Area_Highlights and Pins of `feedbackId` while its draft is shown, for
   * example by leaving it out of the entries passed to `render()` (Req 17.2).
   */
  hide?: (feedbackId: string) => void;
  /** Renders the stored Markup of `feedbackId` again after the edit ended (Req 17.7). */
  show?: (feedbackId: string) => void;
  /** Activates a Selection_Tool, such as `ToolController.setTool`. */
  setTool?: (tool: SelectionTool) => void;
  /** The PaintLayer: numbered outlines of the other items and redraws after draft changes. */
  layer?: { setGroupItems(items: readonly GroupOutline[]): void; redraw(): void };
  /** The PaintSurface, suspended while the Markup is built and sent. */
  surface?: { setSuspended(suspended: boolean): void };
  /** The MarkupDraft changed; pass `ToolController.markupChanged`. */
  onDraftChanged?: () => void;
  /** The edit changed (open, items); pass `ToolController.refresh`. */
  onChange?: () => void;
  /** Polite live region text, such as `ToolController.announce` (Req 13.3). */
  announce?: (text: string) => void;
  /** Closes the Composer and clears the thread selection before the edit starts. */
  beforeStart?: () => void;
  /** Opens the ConflictDialog on a 409 `markup_conflict`. Without it a conflict is a failure. */
  conflict?: MarkupConflictPort;
  /** Environment for the AreaBuilder; its `rectOf`, `parentOf` and `positionOf` are used here too. */
  builder?: AreaBuilderEnv;
  /** The Anchor of a selected element. Default: the Anchor_Generator. */
  anchorOf?: (el: Element, x: number, y: number) => Result<Anchor, unknown>;
  timeoutMs?: number;
}

export interface MarkupEditFlow extends EditPort {
  /** True while a Markup_Edit is open. */
  readonly isOpen: boolean;
  /** The Feedback being edited, whose stored Markup is hidden, or null. */
  readonly feedbackId: string | null;
  readonly items: readonly MarkupEditItemView[];
  /** The item whose Markup is in the draft, or null. */
  readonly current: number | null;
  /** True while the Markup is built or the request is pending. */
  readonly busy: boolean;
  /** The item list with Save and Cancel, attached to the slot while an edit is open. */
  readonly element: HTMLElement;
  /** Whether "Edit markup" may be offered for this Feedback (Req 17.1, 17.12). */
  canEdit(feedbackId: string): boolean;
  /** Opens a Markup_Edit. Returns false when `canEdit` does not hold. */
  start(feedbackId: string): boolean;
  /** Loads another located item into the draft (Req 17.5). */
  editItem(index: number): boolean;
  /** Returns the current item to the list and empties the draft. */
  finishItem(): boolean;
  /** Removes an item; removing the Primary_Item promotes the next one (Req 17.5). */
  remove(index: number): boolean;
  /** An Element_Tool selection during the edit (Req 17.4, 17.5). */
  select(target: Element, clientX: number, clientY: number): boolean;
  /** The ToolController `onDone` part for a Markup_Edit. */
  onDone(ctx: DoneContext): string | void;
  /** Builds every item and sends one `patchMarkup` (Req 17.6). Null when nothing was sent. */
  save(): Promise<SaveOutcome | null>;
  /** Discards the draft with no request and renders the stored Markup again (Req 17.7). */
  cancel(): void;
  /** Ends the edit when Review_Mode left `editMarkup` for it. Call from `onChange`. */
  sync(): void;
  destroy(): void;
}

/** One item while editing. */
type EditItem = {
  /** Stored or selected Anchor; null for Markup added in this edit (built on save). */
  anchor: Anchor | null;
  /** The stored Area, sent unchanged for an unresolved item. */
  storedArea: AreaV1 | null;
  /** The element the item is on; null for an unresolved item, which is sent as stored. */
  target: Element | null;
  /** The item's Markup relative to its hosts; null for an element item. */
  markup: DraftSnapshot | null;
};

type Edit = {
  readonly id: string;
  readonly title: string;
  version: number;
  items: EditItem[];
  current: number | null;
  pending: boolean;
};

const BUTTON = { type: "button" } as const;

/** A box that contains every placement, so loading never drops Markup outside its element. */
const EVERYWHERE: Rect = { left: -1e7, top: -1e7, width: 2e7, height: 2e7 };

function versionOf(feedback: FeedbackDTO): number | null {
  const v = feedback.markupVersion;
  return typeof v === "number" && Number.isInteger(v) && v >= 1 ? v : null;
}

function isEmptySnapshot(s: DraftSnapshot): boolean {
  return s.base === null && s.strokes.length === 0 && s.arrows.length === 0;
}

function sameSnapshot(a: DraftSnapshot, b: DraftSnapshot): boolean {
  const same = <T>(x: readonly T[], y: readonly T[]) =>
    x.length === y.length && x.every((v, i) => v === y[i]);
  return a.base === b.base && same(a.strokes, b.strokes) && same(a.arrows, b.arrows);
}

function hasShape(s: DraftSnapshot): boolean {
  return s.base !== null || s.strokes.length > 0;
}

/** The tool that matches stored Markup (design table "Stored Markup / Tool"). */
export function toolFor(markup: DraftSnapshot | null): SelectionTool {
  if (markup === null) return "element";
  if (hasShape(markup)) return "area";
  return markup.arrows.length > 0 ? "arrow" : "element";
}

function kindOf(item: EditItem, markup: DraftSnapshot | null): EditItemKind {
  if (item.target === null) return "unlocated";
  if (markup === null) return "element";
  if (hasShape(markup)) return "area";
  return markup.arrows.length > 0 ? "arrow" : "empty";
}

export function createMarkupEditFlow(options: MarkupEditFlowOptions): MarkupEditFlow {
  const { ui, api, panel, store, reviewMode, draft, notice, isExcluded, conflict } = options;
  const builder = options.builder ?? {};
  const rectOf = builder.rectOf ?? domRectOf;
  const timeoutMs = options.timeoutMs ?? REATTACH_TIMEOUT_MS;
  const anchorOf =
    options.anchorOf ??
    ((node: Element, x: number, y: number) => generateAnchor(node, x, y, { isExcluded }));
  const announce = (text: string) => options.announce?.(text);
  const doc = ui.doc;

  let open: Edit | null = null;
  let destroyed = false;

  // Item list and controls.
  const ac = new AbortController();
  const heading = el(doc, "p", { className: TOOLBAR_PROMPT_CLASS });
  const list = el(doc, "ol", {
    className: ARROW_LIST_CLASS,
    attrs: { "aria-label": "Markup items" },
  });
  const saveButton = el(doc, "button", {
    text: "Save markup",
    attrs: { ...BUTTON, "data-action": "edit-save" },
  });
  const cancelButton = el(doc, "button", {
    text: "Cancel edit",
    attrs: { ...BUTTON, "data-action": "edit-cancel" },
  });
  const element = el(doc, "div", { attrs: { role: "group", "aria-label": "Edit markup" } }, [
    heading,
    list,
    el(doc, "div", { className: TOOLBAR_ROW_CLASS }, [saveButton, cancelButton]),
  ]);
  const container = (): Node => options.slot ?? ui.shadow;

  element.addEventListener(
    "click",
    (event) => {
      const button = (event.target as Element | null)?.closest?.("button");
      if (button == null || !element.contains(button) || button.disabled) return;
      const index = Number(button.getAttribute("data-index"));
      switch (button.getAttribute("data-action")) {
        case "edit-save":
          void flow.save();
          return;
        case "edit-cancel":
          flow.cancel();
          return;
        case "edit-item":
          flow.editItem(index);
          return;
        case "edit-remove":
          flow.remove(index);
          return;
      }
    },
    { signal: ac.signal },
  );

  const feedbackOf = (id: string): FeedbackDTO | null =>
    store.items().find((i) => i.feedback.id === id)?.feedback ?? null;

  const canEdit = (id: string): boolean => {
    if (destroyed || api.patchMarkup === undefined || typeof id !== "string") return false;
    const feedback = feedbackOf(id);
    return (
      feedback !== null &&
      feedback.canEditMarkup === true &&
      versionOf(feedback) !== null &&
      store.located.has(id)
    );
  };

  const layerKeyOf = (node: Element): LayerKey =>
    layerOf(node, { positionOf: builder.positionOf, parentOf: builder.parentOf });

  /** The stored Area of a located item, in px relative to its Reference element. */
  function loadMarkup(item: FeedbackStoreGroupItem<Element>, target: Element): DraftSnapshot {
    const area = item.area!;
    let placement: Placement = placeAreaOn(area, target, item.contentTargets, builder);
    if (placement === null) {
      // Entirely outside the element's visible box: still load it where it was stored.
      const contentRects = (area.contentAnchors ?? []).map((_, i) => {
        const t = item.contentTargets[i] ?? null;
        return t !== null && t.isConnected ? rectOf(t) : null;
      });
      placement = placeArea(area, rectOf(target), contentRects, { visibleRect: EVERYWHERE });
    }
    const host = rectOf(target);
    const toHost = (x: number, y: number): Point => {
      const p = placement!.toPx(x, y);
      return { x: p.x - host.left, y: p.y - host.top };
    };
    const polygons = area.shape.map((poly) => {
      const out: number[] = [];
      for (let k = 0; k + 1 < poly.length; k += 2) {
        const p = toHost(poly[k]!, poly[k + 1]!);
        out.push(p.x, p.y);
      }
      return out;
    });
    const base: BaseShape | null = polygons.length > 0 ? { host: target, polygons } : null;
    const layers: ReadonlySet<LayerKey> = new Set<LayerKey>([layerKeyOf(target)]);
    const arrows = area.arrows.map(([x1, y1, x2, y2]) => {
      const s = toHost(x1, y1);
      const e = toHost(x2, y2);
      return { host: target, sx: s.x, sy: s.y, ex: e.x, ey: e.y, layers };
    });
    return { strokes: [], arrows, base };
  }

  /** The items of a Feedback for an edit. Items whose stored Anchor failed cannot be sent. */
  function itemsOf(id: string): EditItem[] {
    return (store.itemsFor(id) ?? []).flatMap((item): EditItem[] => {
      if (item.anchor === null) return [];
      const target = item.target;
      const markup = target !== null && item.area !== null ? loadMarkup(item, target) : null;
      return [{ anchor: item.anchor, storedArea: item.area, target, markup }];
    });
  }

  /** Loads `index` (or nothing) into the draft. The undo stack starts empty (Req 17.3). */
  function loadDraft(edit: Edit, index: number | null): void {
    draft.cancelStroke();
    draft.cancelArrow();
    const markup = index === null ? null : (edit.items[index]?.markup ?? null);
    if (markup === null) draft.reset();
    else {
      draft.reset({
        base: markup.base,
        arrows: markup.arrows.map((a): AddArrowInput => ({
          host: a.host,
          sx: a.sx,
          sy: a.sy,
          ex: a.ex,
          ey: a.ey,
          layers: a.layers,
        })),
      });
      // Strokes painted earlier in this edit are part of its changes, so undo may remove them.
      for (const s of markup.strokes) {
        draft.addStroke({
          host: s.host,
          shape: s.shape,
          points: s.points,
          brush: s.brush,
          layers: s.layers,
        });
      }
    }
    options.layer?.redraw();
    options.onDraftChanged?.();
  }

  /** Keeps the draft's Markup in the current item. */
  function stash(edit: Edit): void {
    if (edit.current === null) return;
    const item = edit.items[edit.current];
    if (item === undefined) return;
    const snapshot = draft.snapshot();
    if (item.markup === null && isEmptySnapshot(snapshot)) return;
    item.markup = snapshot;
  }

  /** The Markup box of an item relative to `item.target`, for its outline. */
  function outlineBox(item: EditItem): LayerRect | undefined {
    const markup = item.markup;
    if (markup === null || item.target === null || isEmptySnapshot(markup)) return undefined;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const add = (host: Element, xs: readonly number[], pad: number) => {
      const r = rectOf(host);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        minX = Math.min(minX, r.left + xs[k]! - pad);
        maxX = Math.max(maxX, r.left + xs[k]! + pad);
        minY = Math.min(minY, r.top + xs[k + 1]! - pad);
        maxY = Math.max(maxY, r.top + xs[k + 1]! + pad);
      }
    };
    if (markup.base !== null) for (const p of markup.base.polygons) add(markup.base.host, p, 0);
    for (const s of markup.strokes) add(s.host, s.points, s.brush / 2);
    for (const a of markup.arrows) add(a.host, [a.sx, a.sy, a.ex, a.ey], 4);
    if (!(maxX > minX && maxY > minY)) return undefined;
    const t = rectOf(item.target);
    return { left: minX - t.left, top: minY - t.top, width: maxX - minX, height: maxY - minY };
  }

  function views(edit: Edit): MarkupEditItemView[] {
    return edit.items.map((item, i) => ({
      kind: kindOf(item, i === edit.current ? currentMarkup(item) : item.markup),
      anchor: item.anchor,
      target: item.target,
    }));
  }

  /** The live Markup of the current item: the draft, or null for an element item left empty. */
  function currentMarkup(item: EditItem): DraftSnapshot | null {
    const snapshot = draft.snapshot();
    return item.markup === null && isEmptySnapshot(snapshot) ? null : snapshot;
  }

  function render(): void {
    if (destroyed) return;
    const edit = open;
    if (edit === null) {
      element.remove();
      options.layer?.setGroupItems([]);
      return;
    }
    heading.textContent = EDIT_TEXT.heading(edit.title);
    const active = (container().getRootNode() as Document | ShadowRoot).activeElement;
    const focused =
      active !== null && element.contains(active)
        ? {
            action: active.getAttribute("data-action"),
            index: Number(active.getAttribute("data-index")),
          }
        : null;
    const many = edit.items.length > 1;
    const itemViews = views(edit);
    list.replaceChildren(
      ...itemViews.map((view, i) => {
        const n = String(i + 1);
        const editing = i === edit.current;
        const editButton = el(doc, "button", {
          text: "Edit",
          attrs: {
            ...BUTTON,
            "data-action": "edit-item",
            "data-index": String(i),
            "aria-label": `Edit item ${n}`,
          },
        });
        editButton.hidden = editing || view.kind === "unlocated";
        editButton.disabled = edit.pending;
        const remove = el(doc, "button", {
          text: "Remove",
          attrs: {
            ...BUTTON,
            "data-action": "edit-remove",
            "data-index": String(i),
            "aria-label": `Remove item ${n}`,
          },
        });
        remove.hidden = !many;
        remove.disabled = edit.pending;
        const label = `Item ${n}: ${EDIT_ITEM_LABELS[view.kind]}${editing ? " (editing)" : ""}`;
        return el(doc, "li", {}, [el(doc, "span", { text: label }), editButton, remove]);
      }),
    );
    list.hidden = !many && edit.current !== null;
    saveButton.disabled = edit.pending;
    if (element.parentNode !== container()) container().appendChild(element);
    options.layer?.setGroupItems(
      edit.items.flatMap((item, i): GroupOutline[] => {
        if (i === edit.current || item.target === null) return [];
        const box = outlineBox(item);
        return [
          { element: item.target, ...(box === undefined ? {} : { box }), label: String(i + 1) },
        ];
      }),
    );
    // Keep keyboard focus on the control that was rebuilt, or on Save.
    if (focused !== null && (focused.action === "edit-item" || focused.action === "edit-remove")) {
      const target = list.querySelector<HTMLButtonElement>(
        `button[data-action="${focused.action}"][data-index="${focused.index}"]:not([hidden])`,
      );
      (target ?? saveButton).focus();
    }
    options.onChange?.();
  }

  /** Ends the edit locally: discards the draft and renders the stored Markup again. */
  function endLocal(edit: Edit): void {
    if (open !== edit) return;
    open = null;
    draft.cancelStroke();
    draft.cancelArrow();
    draft.reset();
    options.surface?.setSuspended(false);
    render();
    options.layer?.redraw();
    options.onDraftChanged?.();
    options.show?.(edit.id);
  }

  const editingThis = (edit: Edit): boolean =>
    reviewMode.state.kind === "editMarkup" && reviewMode.state.feedbackId === edit.id;

  /** Ends the edit and returns Review_Mode to `select`. */
  function close(edit: Edit): void {
    endLocal(edit);
    if (editingThis(edit)) reviewMode.returnToSelect();
  }

  function showConflict(edit: Edit, patch: MarkupPatch, latest: FeedbackDTO): void {
    let settled = false;
    conflict?.show({
      feedbackId: edit.id,
      current: latest,
      patch,
      keepMine() {
        if (settled || destroyed || open !== edit || edit.pending) return;
        settled = true;
        const version = versionOf(latest);
        if (version === null) {
          options.surface?.setSuspended(false);
          notice.show(EDIT_TEXT.failed(EDIT_TEXT.unavailable), "error");
          return;
        }
        edit.version = version;
        notice.hide();
        void send(edit, { ...patch, expectedMarkupVersion: version });
      },
      useTheirs() {
        if (settled || destroyed) return;
        settled = true;
        store.applyMarkup(latest);
        notice.hide();
        if (open === edit) close(edit);
      },
    });
  }

  async function send(edit: Edit, patch: MarkupPatch): Promise<SaveOutcome> {
    edit.pending = true;
    render();
    announce(EDIT_TEXT.saving);
    let request: Promise<ApiResult<FeedbackDTO>>;
    try {
      request =
        api.patchMarkup === undefined
          ? Promise.resolve({ ok: false, kind: "server", message: EDIT_TEXT.unavailable })
          : api.patchMarkup(edit.id, patch);
    } catch (e) {
      request = Promise.reject(e instanceof Error ? e : new Error(String(e)));
    }
    const result = await withTimeout(request, timeoutMs);
    edit.pending = false;
    if (destroyed) return "failed";
    const stillOpen = open === edit;
    if (result.ok) {
      // The server holds the new Markup; show it even if the edit was cancelled meanwhile.
      if (result.data.id === edit.id) store.applyMarkup(result.data);
      panel.notifyMarkupEdited?.(edit.id);
      if (stillOpen) close(edit);
      notice.show(EDIT_TEXT.saved);
      announce(EDIT_TEXT.saved);
      return "saved";
    }
    const latest = result.current;
    if (
      result.kind === "conflict" &&
      latest !== undefined &&
      latest.id === edit.id &&
      conflict !== undefined &&
      stillOpen
    ) {
      // The draft stays as it is while the reviewer chooses (Req 20.9).
      render();
      showConflict(edit, patch, latest);
      return "conflict";
    }
    if (stillOpen) {
      // The draft stays open and the stored Markup stays as rendered (Req 17.8).
      options.surface?.setSuspended(false);
      render();
      notice.show(EDIT_TEXT.failed(result.message), "error");
    }
    return "failed";
  }

  async function save(): Promise<SaveOutcome | null> {
    const edit = open;
    if (destroyed || edit === null || edit.pending) return null;
    stash(edit);
    const before = draft.snapshot();
    edit.pending = true;
    render();
    options.surface?.setSuspended(true);
    const built: { anchor: Anchor; area: AreaV1 | null }[] = [];
    let refusal: string | null = null;
    for (let i = 0; i < edit.items.length; i++) {
      const item = edit.items[i]!;
      const many = edit.items.length > 1;
      const refuse = (text: string) => (many ? EDIT_TEXT.itemRefused(i + 1, text) : text);
      if (item.target === null) {
        // Unresolved: sent as stored (Req 17.12).
        built.push({ anchor: item.anchor!, area: item.storedArea });
        continue;
      }
      if (item.markup === null) {
        built.push({ anchor: item.anchor!, area: null });
        continue;
      }
      if (isEmptySnapshot(item.markup)) {
        refusal = refuse(DONE_MESSAGES.empty);
        break;
      }
      let result: BuildResult;
      try {
        result = await build(item.markup, builder);
      } catch {
        result = { ok: false, reason: "too_complex" };
      }
      if (!result.ok) {
        refusal = refuse(DONE_MESSAGES[result.reason]);
        break;
      }
      // New Content_Anchors come with the new Area, which clears a Moved_Indicator (Req 19.8).
      built.push({ anchor: result.anchor, area: result.area });
    }
    edit.pending = false;
    if (destroyed || open !== edit || !sameSnapshot(before, draft.snapshot())) {
      if (!destroyed && open === edit) {
        options.surface?.setSuspended(false);
        render();
      }
      return null;
    }
    if (refusal !== null) {
      options.surface?.setSuspended(false);
      render();
      notice.show(refusal, "error");
      return "refused";
    }
    const [primary, ...rest] = built;
    if (primary === undefined) {
      options.surface?.setSuspended(false);
      render();
      return null;
    }
    const group: GroupItemV1[] = rest.map((item) => ({ anchor: item.anchor, area: item.area }));
    const patch: MarkupPatch = {
      anchor: primary.anchor,
      area: primary.area,
      // One item saves as ordinary Feedback with no Group data (Req 17.5).
      group: group.length > 0 ? { version: 1, items: group } : null,
      expectedMarkupVersion: edit.version,
    };
    notice.hide();
    return send(edit, patch);
  }

  const flow: MarkupEditFlow = {
    get isOpen() {
      return open !== null;
    },
    get feedbackId() {
      return open?.id ?? null;
    },
    get items() {
      return open === null ? [] : views(open);
    },
    get current() {
      return open?.current ?? null;
    },
    get busy() {
      return open?.pending === true;
    },
    element,
    canEdit,

    start(feedbackId) {
      if (!canEdit(feedbackId)) return false;
      if (open !== null) {
        if (open.id === feedbackId) return true;
        if (open.pending) return false;
        endLocal(open);
      }
      const feedback = feedbackOf(feedbackId)!;
      const items = itemsOf(feedbackId);
      const first = items.findIndex((item) => item.target !== null);
      if (first === -1) return false;
      options.beforeStart?.();
      notice.hide();
      reviewMode.startEdit(feedbackId);
      if (reviewMode.state.kind !== "editMarkup" || reviewMode.state.feedbackId !== feedbackId) {
        return false;
      }
      const edit: Edit = {
        id: feedbackId,
        title: feedback.title,
        version: versionOf(feedback)!,
        items,
        current: first,
        pending: false,
      };
      open = edit;
      options.hide?.(feedbackId);
      loadDraft(edit, first);
      options.setTool?.(toolFor(items[first]!.markup));
      render();
      announce(EDIT_TEXT.started(edit.title));
      return true;
    },

    editItem(index) {
      const edit = open;
      if (destroyed || edit === null || edit.pending) return false;
      const item = Number.isInteger(index) ? edit.items[index] : undefined;
      if (item === undefined) return false;
      if (index === edit.current) return true;
      if (item.target === null) {
        notice.show(EDIT_TEXT.itemUnlocated, "error");
        return false;
      }
      stash(edit);
      edit.current = index;
      loadDraft(edit, index);
      options.setTool?.(toolFor(item.markup));
      render();
      announce(EDIT_TEXT.editing(index + 1));
      return true;
    },

    finishItem() {
      const edit = open;
      if (destroyed || edit === null || edit.pending || edit.current === null) return false;
      const index = edit.current;
      stash(edit);
      edit.current = null;
      loadDraft(edit, null);
      render();
      announce(EDIT_TEXT.kept(index + 1));
      return true;
    },

    remove(index) {
      const edit = open;
      if (destroyed || edit === null || edit.pending) return false;
      if (!Number.isInteger(index) || index < 0 || index >= edit.items.length) return false;
      if (edit.items.length === 1) {
        notice.show(EDIT_TEXT.lastItem, "error");
        return false;
      }
      edit.items.splice(index, 1);
      // The next item becomes the Primary_Item when item 1 is removed (Req 17.5).
      if (edit.current === index) {
        edit.current = null;
        loadDraft(edit, null);
      } else if (edit.current !== null && index < edit.current) {
        edit.current -= 1;
      }
      render();
      announce(EDIT_TEXT.removed(index + 1));
      return true;
    },

    select(target, clientX, clientY) {
      const edit = open;
      if (destroyed || edit === null || edit.pending) return false;
      const anchor = anchorOf(target, clientX, clientY);
      if (!anchor.ok) {
        notice.show(SELECTION_ERROR_MESSAGE, "error");
        return false;
      }
      notice.hide();
      const item: EditItem = { anchor: anchor.value, storedArea: null, target, markup: null };
      if (edit.current !== null) {
        // The selection replaces the item's Anchor and clears its Markup (Req 17.4).
        const index = edit.current;
        edit.items[index] = item;
        loadDraft(edit, index);
        render();
        announce(EDIT_TEXT.replaced(index + 1));
        return true;
      }
      edit.items.push(item);
      render();
      announce(EDIT_TEXT.added(edit.items.length));
      return true;
    },

    onDone(ctx) {
      const edit = open;
      if (destroyed || edit === null || edit.pending) return;
      if (ctx.mode.kind !== "editMarkup" || ctx.mode.feedbackId !== edit.id) return;
      if (edit.current !== null && (edit.items.length > 1 || ctx.group)) {
        flow.finishItem();
        return;
      }
      if (edit.current === null && !draft.isEmpty()) {
        // Markup painted with no item open becomes a new item (Req 17.5).
        const snapshot = draft.snapshot();
        const host = snapshot.base?.host ?? snapshot.strokes[0]?.host ?? snapshot.arrows[0]!.host;
        edit.items.push({ anchor: null, storedArea: null, target: host, markup: snapshot });
        loadDraft(edit, null);
        render();
        announce(EDIT_TEXT.added(edit.items.length));
        return;
      }
      void flow.save();
    },

    save,

    cancel() {
      const edit = open;
      if (destroyed || edit === null) return;
      close(edit);
      notice.hide();
      announce(EDIT_TEXT.cancelled);
    },

    sync() {
      const edit = open;
      if (edit !== null && !editingThis(edit)) endLocal(edit);
    },

    destroy() {
      if (destroyed) return;
      const edit = open;
      if (edit !== null) endLocal(edit);
      destroyed = true;
      ac.abort();
      element.remove();
    },
  };
  return flow;
}
