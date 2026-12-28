// GroupDraft and GroupList: the draft Group collected while the Group toggle is on (design
// "GroupDraft and GroupList"; Req 16.2 to 16.7, 18.8).
//
// While the Group toggle is on, each completed selection becomes a Group_Item instead of opening
// the Composer (Req 16.2):
// - an Element_Tool click (`onSelect` or `addElement`);
// - an Area_Tool or Arrow_Tool Done with Markup in the draft, which runs the AreaBuilder for that
//   Markup and then clears the draft (`onDone`);
// - the release of each Arrow, which runs the AreaBuilder for that one Arrow (`onArrowEnd`).
//
// Each item runs the AreaBuilder, and so the Req 18 layer check, on its own Markup only, so one
// Group can hold items on fixed and on scrolling content (Req 18.8). A refused item keeps its
// Markup in the draft and shows the message of the non-group Done flow.
//
// Items are numbered in order: the PaintLayer draws a numbered outline per item and the GroupList,
// rendered into the MarkupPanel's `groupSlot`, lists them with Remove and Clear (Req 16.3). Done
// with no Markup in the draft opens the Composer once, beside the first item (Req 16.4). The first
// item is sent as `anchor` and `area`, items 2 to n as `group`; a single item sends no `group`
// (Req 16.4, 16.5). A 413 keeps the draft and shows the Req 16.7 message. After a Canonical_URL
// change, new items and submission are blocked and the draft is discarded only on confirmation
// (Req 16.6).
//
// The GroupDraft is the ToolController `group` port. Listeners sit on the GroupList's own
// elements and share one AbortController (Req 12.2). Text reaches the DOM through `textContent`.
import type { Anchor, AreaV1, GroupV1, Result } from "@pinpoint/shared";
import { generateAnchor, type IsExcluded, type Rect } from "../anchor-generator";
import { build, type AreaBuilderEnv, type BuildResult } from "../area/area-builder";
import type { Composer, OpenForInput } from "../composer";
import { el } from "../dom";
import type { ApiResult } from "../hosts";
import { SELECTION_ERROR_MESSAGE } from "../notice";
import type { Arrow, ArrowResult, DraftSnapshot, MarkupDraft } from "../paint/markup-draft";
import type { GroupOutline, LayerRect } from "../paint/paint-layer";
import { ARROW_LIST_CLASS, TOOLBAR_PROMPT_CLASS } from "../styles";
import { BROAD_AREA_NOTICE, DONE_MESSAGES, type NoticeTone } from "../tools/area-done";
import type { DoneContext, GroupPort } from "../tools/tool-controller";
import { isPaintingTool } from "../tools/tool-model";

/** Shown on a 413 for a Group; the draft is kept (Req 16.7). */
export const GROUP_TOO_LARGE_MESSAGE = "This group is too large to save. Remove some items.";
/** Shown while the Canonical_URL differs from the Group's Page (Req 16.6). */
export const GROUP_PAGE_MESSAGE = "This group belongs to the previous page. Discard it?";

export type GroupItemKind = "element" | "area" | "arrow";

export const GROUP_ITEM_LABELS: Readonly<Record<GroupItemKind, string>> = {
  element: "Element",
  area: "Area",
  arrow: "Arrow",
};

/** One draft Group_Item. */
export interface GroupItem {
  readonly kind: GroupItemKind;
  readonly anchor: Anchor;
  readonly area: AreaV1 | null;
  /** The element the outline and the Composer placement follow: the selection or the Reference element. */
  readonly element: Element;
  /** The Markup box relative to `element`'s top-left corner, or null for the whole element box. */
  readonly box: LayerRect | null;
}

/** The Composer payload of a Group: the Primary_Item, plus items 2 to n as `group` (Req 16.5). */
export type GroupSubmission = {
  readonly anchor: Anchor;
  readonly area?: AreaV1;
  readonly group?: GroupV1;
};

/**
 * The payload for `items`, or null without items. One item gives `{ anchor, area }` and no
 * `group` (Req 16.4); more give items 2 to n in `group`, in order (Req 16.5).
 */
export function groupSubmission(
  items: readonly Pick<GroupItem, "anchor" | "area">[],
): GroupSubmission | null {
  const [first, ...rest] = items;
  if (first === undefined) return null;
  return {
    anchor: first.anchor,
    ...(first.area !== null ? { area: first.area } : {}),
    ...(rest.length > 0
      ? {
          group: {
            version: 1 as const,
            items: rest.map((item) => ({ anchor: item.anchor, area: item.area })),
          },
        }
      : {}),
  };
}

type ApiFailure = Extract<ApiResult<unknown>, { ok: false }>;

/**
 * True for the API's 413 `payload_too_large`. Host ApiClients that do not pass the `code` map a
 * 413 to `validation` with the server message and no `fields`, so that shape is accepted too.
 */
export function isPayloadTooLarge(error: ApiFailure): boolean {
  if (error.code !== undefined) return error.code === "payload_too_large";
  return (
    error.kind === "validation" &&
    (error.fields === undefined || error.fields.length === 0) &&
    /too large/i.test(error.message)
  );
}

export interface GroupDraftOptions {
  /** The MarkupPanel container the GroupList renders into (`ToolSwitcher.groupSlot`). */
  slot: HTMLElement;
  /** The one MarkupDraft the ToolController owns. */
  draft: MarkupDraft;
  composer: Pick<Composer, "openFor" | "close" | "isOpen">;
  /** Shows a message inside the Pinpoint_UI_Root, such as `Notice.show`. */
  notify: (text: string, tone: NoticeTone) => void;
  /** The PaintLayer: numbered outlines and redraws after the draft changed. */
  layer?: { setGroupItems(items: readonly GroupOutline[]): void; redraw(): void };
  /** The PaintSurface, suspended during a build and while the Composer is open for the Group. */
  surface?: { setSuspended(suspended: boolean): void };
  /** Polite live region text, such as `ToolController.announce` (Req 13.3). */
  announce?: (text: string) => void;
  /** The Group changed (size, Page state); pass `ToolController.refresh`. */
  onChange?: () => void;
  /** The MarkupDraft changed; pass `ToolController.markupChanged`. */
  onDraftChanged?: () => void;
  /** Whether a completed selection goes to the Group: the Group toggle is on in select mode. */
  collecting?: () => boolean;
  /** False once Review_Mode is off; a build finishing after that adds nothing. Default: true. */
  isActive?: () => boolean;
  /** The element that receives focus when the Composer closes. */
  returnFocus?: () => Element | null;
  /** Environment for the AreaBuilder. Its `rectOf` and `isExcluded` are used here too. */
  builder?: AreaBuilderEnv;
  /** The Anchor of a clicked element. Default: the Anchor_Generator. */
  anchorOf?: (el: Element, x: number, y: number) => Result<Anchor, unknown>;
  isExcluded?: IsExcluded;
  /** The current Canonical_URL. Later changes arrive through `setPage`. */
  page?: string | null;
}

export interface GroupDraft extends GroupPort {
  readonly size: number;
  readonly items: readonly GroupItem[];
  /** True while an item's build or a queued submission is pending. */
  readonly busy: boolean;
  /** True while the Canonical_URL differs from the Page the items were collected on (Req 16.6). */
  readonly stale: boolean;
  /** The GroupList root, attached to the slot while the Group has items. */
  readonly element: HTMLElement;
  /** ClickInterceptor `onSelect` routing: adds the element when collecting and returns true. */
  onSelect(target: Element, clientX: number, clientY: number): boolean;
  /** Adds an Element_Tool selection as a Group_Item. */
  addElement(target: Element, clientX: number, clientY: number): boolean;
  /** Builds the draft's Markup as one Group_Item and clears the draft on success. */
  addMarkup(): Promise<BuildResult | null>;
  /** PaintSurface `onArrowEnd`: while collecting, the released Arrow becomes its own item. */
  onArrowEnd(result: ArrowResult): void;
  /** The ToolController `onDone` port for the Group; ignores Done that belongs to `area-done`. */
  onDone(ctx: DoneContext): string | void;
  /** Opens the Composer once for the whole Group (Req 16.4). */
  submit(): boolean;
  remove(index: number): boolean;
  /** Discards every item without asking. */
  clear(): void;
  /** Reports the current Canonical_URL after `setPageUrl` (Req 16.6). */
  setPage(url: string | null): void;
  /** Removes the GroupList and its listeners and refuses further work. Idempotent. */
  destroy(): void;
}

const BUTTON = { type: "button" } as const;

function sameSnapshot(a: DraftSnapshot, b: DraftSnapshot): boolean {
  const same = <T>(x: readonly T[], y: readonly T[]) =>
    x.length === y.length && x.every((v, i) => v === y[i]);
  return a.base === b.base && same(a.strokes, b.strokes) && same(a.arrows, b.arrows);
}

const noop = () => undefined;

export function createGroupDraft(options: GroupDraftOptions): GroupDraft {
  const { slot, draft, composer, notify, layer, surface } = options;
  const doc = slot.ownerDocument;
  const builder = options.builder ?? {};
  const rectOf = builder.rectOf ?? ((node: Element): Rect => node.getBoundingClientRect());
  const isExcluded = options.isExcluded ?? builder.isExcluded;
  const anchorOf =
    options.anchorOf ??
    ((node: Element, x: number, y: number) =>
      generateAnchor(node, x, y, isExcluded === undefined ? {} : { isExcluded }));
  const collecting = options.collecting ?? (() => true);
  const isActive = options.isActive ?? (() => true);
  const announce = (text: string) => options.announce?.(text);

  let items: GroupItem[] = [];
  let page: string | null = options.page ?? null;
  /** The Page the current items were collected on. */
  let groupPage: string | null = null;
  let stale = false;
  /** Incremented by `clear`, so builds started before it add nothing. */
  let generation = 0;
  let pending = 0;
  let queue: Promise<void> = Promise.resolve();
  /** The Composer input while the Composer is open for this Group. */
  let composerInput: OpenForInput | null = null;
  let destroyed = false;

  // GroupList DOM.
  const ac = new AbortController();
  const promptText = el(doc, "span", { text: GROUP_PAGE_MESSAGE });
  const prompt = el(doc, "p", { className: TOOLBAR_PROMPT_CLASS, attrs: { role: "alert" } }, [
    promptText,
    el(doc, "button", { text: "Discard", attrs: { ...BUTTON, "data-action": "group-discard" } }),
  ]);
  prompt.hidden = true;
  const list = el(doc, "ol", {
    className: ARROW_LIST_CLASS,
    attrs: { "aria-label": "Grouped items" },
  });
  const clearButton = el(doc, "button", {
    text: "Clear group",
    attrs: { ...BUTTON, "data-action": "group-clear" },
  });
  const element = el(doc, "div", { attrs: { role: "group", "aria-label": "Group" } }, [
    prompt,
    list,
    clearButton,
  ]);

  element.addEventListener(
    "click",
    (event) => {
      const button = (event.target as Element | null)?.closest?.("button");
      if (button == null || !element.contains(button)) return;
      switch (button.getAttribute("data-action")) {
        case "group-remove":
          group.remove(Number(button.getAttribute("data-index")));
          return;
        case "group-clear":
          group.clear();
          announce("Grouped items cleared.");
          return;
        case "group-discard":
          group.clear();
          announce("Grouped items discarded.");
          return;
      }
    },
    { signal: ac.signal },
  );

  /** The live viewport box of an item: its Markup box, or the whole element. */
  function itemRect(item: GroupItem): Rect {
    const r = rectOf(item.element);
    const b = item.box;
    return b === null
      ? { left: r.left, top: r.top, width: r.width, height: r.height }
      : { left: r.left + b.left, top: r.top + b.top, width: b.width, height: b.height };
  }

  function renderList(): void {
    // Inside the closed shadow root, the root's `activeElement` is the focused control.
    const active = (slot.getRootNode() as Document | ShadowRoot).activeElement;
    const focusedIndex =
      active !== null && list.contains(active) ? Number(active.getAttribute("data-index")) : null;
    list.replaceChildren(
      ...items.map((item, i) => {
        const n = String(i + 1);
        return el(doc, "li", {}, [
          el(doc, "span", { text: `Item ${n}: ${GROUP_ITEM_LABELS[item.kind]}` }),
          el(doc, "button", {
            text: "Remove",
            attrs: {
              ...BUTTON,
              "data-action": "group-remove",
              "data-index": String(i),
              "aria-label": `Remove item ${n}`,
            },
          }),
        ]);
      }),
    );
    prompt.hidden = !stale;
    if (items.length > 0) {
      if (element.parentNode !== slot) slot.appendChild(element);
    } else {
      element.remove();
    }
    // Keep keyboard focus in the list when the focused Remove button was rebuilt.
    if (focusedIndex !== null && Number.isInteger(focusedIndex) && items.length > 0) {
      const index = Math.min(focusedIndex, items.length - 1);
      const target = list.querySelector<HTMLButtonElement>(`button[data-index="${index}"]`);
      (target ?? clearButton).focus();
    }
  }

  /** Redraws the outlines and the GroupList, and tells the ToolController. */
  function changed(): void {
    if (destroyed) return;
    layer?.setGroupItems(
      items.map((item, i) => ({
        element: item.element,
        ...(item.box === null ? {} : { box: item.box }),
        label: String(i + 1),
      })),
    );
    renderList();
    options.onChange?.();
  }

  function warnStale(): void {
    notify(GROUP_PAGE_MESSAGE, "error");
    announce(GROUP_PAGE_MESSAGE);
  }

  function push(item: GroupItem): void {
    if (items.length === 0) groupPage = page;
    items.push(item);
    changed();
    announce(`Item ${items.length} added to the group.`);
  }

  /** Runs `task` after every earlier build, so items keep the order of the selections. */
  function enqueue<T>(task: () => Promise<T> | T): Promise<T> {
    pending++;
    const run = queue.then(task).finally(() => {
      pending--;
    });
    queue = run.then(noop, noop);
    return run;
  }

  /** Builds `snapshot` as one item. Resolves with the build result, or null when dropped. */
  async function buildItem(
    snapshot: DraftSnapshot,
    gen: number,
  ): Promise<{ result: BuildResult; item: GroupItem | null } | null> {
    let result: BuildResult;
    try {
      result = await build(snapshot, builder);
    } catch {
      result = { ok: false, reason: "too_complex" };
    }
    if (destroyed || gen !== generation || !isActive()) return null;
    if (!result.ok) return { result, item: null };
    const ref = rectOf(result.reference);
    const kind: GroupItemKind =
      snapshot.strokes.length === 0 && snapshot.base === null ? "arrow" : "area";
    return {
      result,
      item: {
        kind,
        anchor: result.anchor,
        area: result.area,
        element: result.reference,
        box: {
          left: result.rect.left - ref.left,
          top: result.rect.top - ref.top,
          width: result.rect.width,
          height: result.rect.height,
        },
      },
    };
  }

  function refuse(result: Extract<BuildResult, { ok: false }>): void {
    // The Markup stays in the draft (Req 3.2, 3.6, 18.3, gap 4).
    notify(DONE_MESSAGES[result.reason], result.reason === "empty" ? "info" : "error");
  }

  function addMarkup(): Promise<BuildResult | null> {
    return enqueue(async () => {
      if (destroyed) return null;
      if (stale) {
        warnStale();
        return null;
      }
      const before = draft.snapshot();
      const gen = generation;
      // Fix the region while the shape is computed, so the item matches what was painted.
      surface?.setSuspended(true);
      const built = await buildItem(before, gen);
      surface?.setSuspended(false);
      if (built === null || !sameSnapshot(before, draft.snapshot())) return null;
      const { result, item } = built;
      if (!result.ok || item === null) {
        if (!result.ok) refuse(result);
        return result;
      }
      if (result.broad) notify(BROAD_AREA_NOTICE, "info");
      push(item);
      draft.reset();
      layer?.redraw();
      options.onDraftChanged?.();
      return result;
    });
  }

  /** Puts a refused Arrow back into the draft, so the reviewer can adjust it. */
  function restoreArrow(arrow: Arrow): void {
    draft.addArrow({
      host: arrow.host,
      sx: arrow.sx,
      sy: arrow.sy,
      ex: arrow.ex,
      ey: arrow.ey,
      layers: arrow.layers,
    });
    layer?.redraw();
    options.onDraftChanged?.();
  }

  function openComposer(): void {
    const payload = groupSubmission(items);
    if (payload === null) return;
    const sentGroup = payload.group !== undefined;
    const input: OpenForInput = {
      rect: itemRect(items[0]!),
      anchor: payload.anchor,
      ...(payload.area !== undefined ? { area: payload.area } : {}),
      ...(payload.group !== undefined ? { group: payload.group } : {}),
      returnFocus: options.returnFocus?.() ?? null,
      onCancel: () => {
        // A newer payload for this Group replaced this one; the Composer is still open.
        if (composerInput !== input) return;
        composerInput = null;
        surface?.setSuspended(false);
      },
      onCreated: () => {
        // One Feedback item for the whole Group was created (Req 16.5).
        composerInput = null;
        generation++;
        items = [];
        groupPage = null;
        stale = false;
        surface?.setSuspended(false);
        changed();
        layer?.redraw();
      },
      onFailed: (error) => {
        if (!sentGroup || !isPayloadTooLarge(error)) return;
        // The draft stays, so the reviewer can remove items and send again (Req 16.7).
        notify(GROUP_TOO_LARGE_MESSAGE, "error");
        announce(GROUP_TOO_LARGE_MESSAGE);
        return GROUP_TOO_LARGE_MESSAGE;
      },
    };
    composerInput = input;
    surface?.setSuspended(true);
    composer.openFor(input);
  }

  const composerOpenForGroup = () => composerInput !== null && composer.isOpen;

  const group: GroupDraft = {
    get size() {
      return items.length;
    },
    get items() {
      return [...items];
    },
    get busy() {
      return pending > 0;
    },
    get stale() {
      return stale;
    },
    element,

    onSelect(target, clientX, clientY) {
      if (destroyed || !collecting()) return false;
      group.addElement(target, clientX, clientY);
      return true;
    },

    addElement(target, clientX, clientY) {
      if (destroyed) return false;
      if (stale) {
        warnStale();
        return false;
      }
      const anchor = anchorOf(target, clientX, clientY);
      if (!anchor.ok) {
        notify(SELECTION_ERROR_MESSAGE, "error");
        return false;
      }
      const item: GroupItem = {
        kind: "element",
        anchor: anchor.value,
        area: null,
        element: target,
        box: null,
      };
      // After pending builds, so items keep the order of the selections.
      if (pending === 0) push(item);
      else {
        const gen = generation;
        void enqueue(() => {
          if (!destroyed && gen === generation) push(item);
        });
      }
      return true;
    },

    addMarkup,

    onArrowEnd(result) {
      if (destroyed || result.kind !== "added" || !collecting()) return;
      if (stale) {
        // The Arrow stays in the draft until the Page question is answered.
        warnStale();
        return;
      }
      const arrow = result.arrow;
      // Take the Arrow out of the draft: it becomes its own Group_Item. Undoing the Arrow that
      // was just added leaves no undo step that would bring it back.
      const arrows = draft.arrows();
      if (arrows[arrows.length - 1] === arrow) draft.undo();
      else {
        const index = arrows.indexOf(arrow);
        if (index === -1) return;
        draft.deleteArrow(index);
      }
      layer?.redraw();
      options.onDraftChanged?.();
      const gen = generation;
      void enqueue(async () => {
        if (destroyed || gen !== generation) return;
        const built = await buildItem({ strokes: [], arrows: [arrow], base: null }, gen);
        if (built === null) return;
        if (!built.result.ok || built.item === null) {
          if (!built.result.ok) refuse(built.result);
          restoreArrow(arrow);
          return;
        }
        if (built.result.broad) notify(BROAD_AREA_NOTICE, "info");
        push(built.item);
      });
    },

    onDone(ctx) {
      if (destroyed || ctx.mode.kind !== "select") return;
      const painting = isPaintingTool(ctx.tool);
      // Without the toggle, Done with a painting tool belongs to the non-group Done flow.
      if (!ctx.group && painting) return;
      if (ctx.group && painting && !draft.isEmpty()) {
        void addMarkup();
        return;
      }
      if (items.length === 0 && pending === 0) {
        if (ctx.group && painting) notify(DONE_MESSAGES.empty, "info");
        return;
      }
      // Pending Arrow builds finish first, so the Composer gets every item.
      if (pending === 0) group.submit();
      else void enqueue(() => void group.submit());
    },

    submit() {
      if (destroyed || items.length === 0 || composerOpenForGroup()) return false;
      if (stale) {
        warnStale();
        return false;
      }
      openComposer();
      return true;
    },

    remove(index) {
      if (destroyed || !Number.isInteger(index) || index < 0 || index >= items.length) {
        return false;
      }
      items.splice(index, 1);
      if (items.length === 0) {
        groupPage = null;
        stale = false;
      }
      changed();
      announce(`Item ${index + 1} removed from the group.`);
      if (composerOpenForGroup()) {
        // The open Composer sends the remaining items, keeping its values.
        if (items.length === 0) composer.close();
        else openComposer();
      }
      return true;
    },

    clear() {
      if (destroyed) return;
      generation++;
      const hadItems = items.length > 0 || stale;
      items = [];
      groupPage = null;
      stale = false;
      if (composerOpenForGroup()) composer.close();
      if (hadItems) changed();
    },

    setPage(url) {
      if (destroyed) return;
      page = url;
      const was = stale;
      stale = items.length > 0 && groupPage !== url;
      if (stale === was) return;
      if (stale) {
        // Sending now would place the items on the new Page (Req 16.6).
        if (composerOpenForGroup()) composer.close();
        warnStale();
      }
      changed();
    },

    destroy() {
      if (destroyed) return;
      generation++;
      items = [];
      if (composerOpenForGroup()) composer.close();
      layer?.setGroupItems([]);
      destroyed = true;
      ac.abort();
      element.remove();
    },
  };
  return group;
}
