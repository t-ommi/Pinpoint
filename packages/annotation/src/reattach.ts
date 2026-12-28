// Reattach flow (Req 28.3 to 28.9). While Review_Mode is in reattach mode for one Feedback, an
// indicator inside the Pinpoint_UI_Root names that Feedback, and the next host element selection
// builds a new Anchor and sends it without the Composer. Escape (handled by the
// ReviewModeController) turns Review_Mode off without a request.
//
// annotation-tools (Req 10, 16.12, design "Reattach flow changes"):
// - "Select element" sends `api.patchMarkup(id, { anchor, area: null, expectedMarkupVersion })`
//   when `patchMarkup` exists and the Feedback carries a Markup_Version, and the mvp
//   `api.reattach(id, anchor)` otherwise (Req 10.3).
// - "Repaint" uses the painting tools in reattach mode: `repaint()` (or `onDone`) runs the
//   AreaBuilder on the MarkupDraft and sends `{ anchor, area, expectedMarkupVersion }` (Req 10.2).
//   `canRepaint` is the ToolController port that offers those tools only when the Feedback (or
//   the Group_Item) has an Area, `patchMarkup` exists and the DTO has `canEditMarkup` (Req 10.1).
// - `startItem(id, index)` reattaches one unresolved Group_Item. The selection replaces that item
//   in a copy of the stored items, and the request carries the full `anchor`, `area` and `group`
//   (Req 16.12). It is offered only with `patchMarkup` and `canEditMarkup` (gap 2).
// - A 409 `markup_conflict` with `current` opens the ConflictDialog through `conflict`; other
//   failures keep the mvp behavior: an error notice and reattach mode stays on (Req 10.4).
import type { Anchor, AreaV1, FeedbackDTO, GroupItemV1 } from "@pinpoint/shared";
import { generateAnchor } from "./anchor-generator";
import { build, type AreaBuilderEnv, type BuildResult } from "./area/area-builder";
import { el } from "./dom";
import type { FeedbackStore } from "./feedback-store";
import type { ApiClient, ApiResult, MarkupPatch, PanelHost } from "./hosts";
import { SELECTION_ERROR_MESSAGE, type Notice } from "./notice";
import type { DraftSnapshot, MarkupDraft } from "./paint/markup-draft";
import type { ReviewModeController, ReviewModeState } from "./review-mode";
import { REATTACH_INDICATOR_CLASS } from "./styles";
import { DONE_MESSAGES } from "./tools/area-done";
import { isPaintingTool, type SelectionTool } from "./tools/tool-model";
import type { UiRoot } from "./ui-root";

/** A reattach request without a response in this time counts as failed (Req 28.9, assumed). */
export const REATTACH_TIMEOUT_MS = 10_000;

export const REATTACH_TEXT = {
  indicator: (title: string) =>
    `Reattaching "${title}". Select the element for this feedback, or press Escape to cancel.`,
  itemIndicator: (title: string, itemNumber: number) =>
    `Reattaching item ${itemNumber} of "${title}". Select the element for this item, or press Escape to cancel.`,
  success: "Feedback reattached.",
  failed: (message: string) =>
    `Reattach failed. ${message} Select another element or press Escape.`.replace(/\s+/g, " "),
  timeout: "No response within 10 seconds.",
  /** The stored Feedback no longer allows this reattachment, for example after a reload. */
  unavailable: "This feedback changed and cannot be reattached this way.",
} as const;

/** Resolves to a `timeout` result when `promise` does not settle within `ms`. */
export function withTimeout<T>(promise: Promise<ApiResult<T>>, ms: number): Promise<ApiResult<T>> {
  return new Promise((resolve) => {
    const timer = setTimeout(
      () => resolve({ ok: false, kind: "timeout", message: REATTACH_TEXT.timeout }),
      ms,
    );
    promise.then(
      (result) => {
        clearTimeout(timer);
        resolve(result);
      },
      (e: unknown) => {
        clearTimeout(timer);
        resolve({
          ok: false,
          kind: "network",
          message: e instanceof Error ? e.message : String(e),
        });
      },
    );
  });
}

/** A Markup_Conflict for the ConflictDialog (task 9.4; Req 20.9 to 20.11). */
export interface MarkupConflictRequest {
  readonly feedbackId: string;
  /** The stored Feedback from the 409 response, shown beside the draft (Req 20.9). */
  readonly current: FeedbackDTO;
  /** The payload that conflicted. */
  readonly patch: MarkupPatch;
  /**
   * "Keep mine": sends `patch` again with `expectedMarkupVersion = current.markupVersion`. A
   * further conflict calls `show` again with the newer `current` (Req 20.10, 20.11). Only the
   * first of `keepMine` and `useTheirs` has an effect.
   */
  keepMine(): void;
  /** "Use theirs": applies `current` to the store, discards the draft and leaves reattach mode. */
  useTheirs(): void;
}

/** The ConflictDialog as the reattach flow sees it. Never retries without the reviewer. */
export interface MarkupConflictPort {
  show(request: MarkupConflictRequest): void;
}

/** The painting tools' state for "Repaint" (Req 10.2). */
export interface RepaintOptions {
  /** The one MarkupDraft the ToolController owns. */
  draft: MarkupDraft;
  /** Environment for the AreaBuilder (UiRoot exclusion, scheduler, injected boxes). */
  builder?: AreaBuilderEnv;
  /** The PaintSurface, suspended while the Area is built and sent. */
  surface?: { setSuspended(suspended: boolean): void };
}

export interface ReattachFlowOptions {
  ui: UiRoot;
  api: Pick<ApiClient, "reattach" | "patchMarkup">;
  panel: Pick<PanelHost, "notifyFeedbackChanged">;
  store: FeedbackStore<Element>;
  reviewMode: ReviewModeController;
  notice: Notice;
  isExcluded: (node: Node) => boolean;
  /** Closes the Composer and clears the thread selection before reattach mode starts. */
  beforeStart?: () => void;
  timeoutMs?: number;
  /** Opens the ConflictDialog on a 409 `markup_conflict`. Without it a conflict is a failure. */
  conflict?: MarkupConflictPort;
  /** Enables "Repaint"; without it `repaint()` does nothing. */
  repaint?: RepaintOptions;
}

export interface ReattachFlow {
  readonly indicator: HTMLElement;
  /** The Group_Item being reattached (0 is the Primary_Item), or null for the whole Feedback. */
  readonly itemIndex: number | null;
  /** Enters reattach mode for an Unlocated_Feedback of the current Page; ignores other ids. */
  start(feedbackId: string): void;
  /**
   * Enters reattach mode for one unresolved Group_Item (Req 16.12). Ignored without
   * `patchMarkup`, without `canEditMarkup` or a Markup_Version, and for resolved or unknown items.
   * For a Feedback with a single item it behaves as `start`.
   */
  startItem(feedbackId: string, itemIndex: number): void;
  /** A host element selection while in reattach mode. */
  select(target: Element, clientX: number, clientY: number): void;
  /**
   * The ToolController `canRepaint` port: whether reattach mode for this Feedback may offer the
   * Area_Tool and Arrow_Tool (Req 1.6, 10.1).
   */
  canRepaint(feedbackId: string): boolean;
  /** The ToolController `onDone` part for reattach mode: runs `repaint` for a painting tool. */
  onDone(ctx: { readonly tool: SelectionTool; readonly mode: ReviewModeState }): void;
  /**
   * Builds the Area from the MarkupDraft and sends it with its Anchor (Req 10.2). A refusal shows
   * the Done message and keeps the draft. Resolves with the build result, or null when nothing
   * was built (not repaintable, busy, stale or destroyed).
   */
  repaint(): Promise<BuildResult | null>;
  /** Keeps the indicator in sync with the Review_Mode state. */
  sync(): void;
  destroy(): void;
}

type Target = { readonly id: string; readonly index: number | null };

/** What one selection sends: the mvp anchor-only request or a Markup `PATCH`. */
type Outgoing =
  | { readonly kind: "anchor"; readonly anchor: Anchor; readonly fromDraft: false }
  | { readonly kind: "patch"; readonly patch: MarkupPatch; readonly fromDraft: boolean };

function versionOf(feedback: FeedbackDTO): number | null {
  const v = feedback.markupVersion;
  return typeof v === "number" && Number.isInteger(v) && v >= 1 ? v : null;
}

function sameSnapshot(a: DraftSnapshot, b: DraftSnapshot): boolean {
  const same = <T>(x: readonly T[], y: readonly T[]) =>
    x.length === y.length && x.every((v, i) => v === y[i]);
  return a.base === b.base && same(a.strokes, b.strokes) && same(a.arrows, b.arrows);
}

export function createReattachFlow(options: ReattachFlowOptions): ReattachFlow {
  const { ui, api, panel, store, reviewMode, notice, isExcluded, conflict } = options;
  const timeoutMs = options.timeoutMs ?? REATTACH_TIMEOUT_MS;
  const indicator = el(ui.doc, "div", {
    className: REATTACH_INDICATOR_CLASS,
    attrs: { role: "status", "aria-live": "polite" },
  });
  indicator.hidden = true;
  ui.shadow.appendChild(indicator);
  // One request (or Repaint build) at a time; a newer start or destroy makes older responses
  // stale for the mode.
  let pending: string | null = null;
  // The item chosen by `start` or `startItem`; it applies while reattach mode is for its id.
  let chosen: Target | null = null;
  let destroyed = false;

  const reattachingId = (): string | null =>
    reviewMode.state.kind === "reattach" ? reviewMode.state.feedbackId : null;

  const targetFor = (id: string): Target =>
    chosen !== null && chosen.id === id ? chosen : { id, index: null };

  const current = (): Target | null => {
    const id = reattachingId();
    return id === null ? null : targetFor(id);
  };

  const feedbackOf = (id: string): FeedbackDTO | null =>
    store.items().find((i) => i.feedback.id === id)?.feedback ?? null;

  const titleOf = (id: string): string | null => feedbackOf(id)?.title ?? null;

  /** A `PATCH` with a non-null `area` or a `group` key needs these (Req 10.1, 16.12, gap 2). */
  const mayChangeMarkup = (feedback: FeedbackDTO): boolean =>
    api.patchMarkup !== undefined &&
    feedback.canEditMarkup === true &&
    versionOf(feedback) !== null;

  const areaOf = (t: Target): AreaV1 | null =>
    t.index === null
      ? (store.markupFor(t.id)?.area ?? null)
      : (store.itemsFor(t.id)?.[t.index]?.area ?? null);

  const canRepaint = (id: string): boolean => {
    if (destroyed || options.repaint === undefined) return false;
    const feedback = feedbackOf(id);
    return feedback !== null && mayChangeMarkup(feedback) && areaOf(targetFor(id)) !== null;
  };

  /**
   * The request for a new `anchor` and `area` of `t`, or null when the stored Feedback no longer
   * allows it. For one Group_Item the other items are kept as stored; items whose stored Anchor
   * failed its parser cannot be sent and are left out.
   */
  const outgoingFor = (
    t: Target,
    anchor: Anchor,
    area: AreaV1 | null,
    fromDraft: boolean,
  ): Outgoing | null => {
    const feedback = feedbackOf(t.id);
    if (feedback === null) return null;
    const version = versionOf(feedback);
    if (t.index === null) {
      if (area === null) {
        // Select element: `area: null` and no `group` key, open to every Role (Req 10.3).
        if (api.patchMarkup === undefined || version === null)
          return { kind: "anchor", anchor, fromDraft: false };
        return {
          kind: "patch",
          patch: { anchor, area: null, expectedMarkupVersion: version },
          fromDraft,
        };
      }
      if (!mayChangeMarkup(feedback) || version === null) return null;
      return { kind: "patch", patch: { anchor, area, expectedMarkupVersion: version }, fromDraft };
    }
    if (!mayChangeMarkup(feedback) || version === null) return null;
    const items = store.itemsFor(t.id);
    if (items === null || t.index >= items.length) return null;
    const next = items.map((item, i) =>
      i === t.index ? { anchor, area } : { anchor: item.anchor, area: item.area },
    );
    const [primary, ...rest] = next;
    if (primary === undefined || primary.anchor === null) return null;
    const group: GroupItemV1[] = rest.flatMap((item) =>
      item.anchor === null ? [] : [{ anchor: item.anchor, area: item.area }],
    );
    return {
      kind: "patch",
      patch: {
        anchor: primary.anchor,
        area: primary.area,
        group: group.length > 0 ? { version: 1, items: group } : null,
        expectedMarkupVersion: version,
      },
      fromDraft,
    };
  };

  const sync = () => {
    const t = current();
    if (t === null) chosen = null;
    const title = t === null ? null : titleOf(t.id);
    if (t === null || title === null) {
      indicator.hidden = true;
      indicator.textContent = "";
      return;
    }
    indicator.textContent =
      t.index === null
        ? REATTACH_TEXT.indicator(title)
        : REATTACH_TEXT.itemIndicator(title, t.index + 1);
    indicator.hidden = false;
  };

  const releaseDraft = (out: Outgoing, reset: boolean) => {
    if (!out.fromDraft || options.repaint === undefined) return;
    if (reset) options.repaint.draft.reset();
    options.repaint.surface?.setSuspended(false);
  };

  const showConflict = (id: string, out: Outgoing & { kind: "patch" }, latest: FeedbackDTO) => {
    let settled = false;
    conflict?.show({
      feedbackId: id,
      current: latest,
      patch: out.patch,
      keepMine() {
        if (settled || destroyed || pending !== null) return;
        const version = versionOf(latest);
        settled = true;
        if (version === null) {
          releaseDraft(out, false);
          notice.show(REATTACH_TEXT.failed(REATTACH_TEXT.unavailable), "error");
          return;
        }
        notice.hide();
        send(id, { ...out, patch: { ...out.patch, expectedMarkupVersion: version } });
      },
      useTheirs() {
        if (settled || destroyed) return;
        settled = true;
        store.applyMarkup(latest);
        releaseDraft(out, true);
        notice.hide();
        if (reattachingId() === id) reviewMode.disable();
        sync();
      },
    });
  };

  const finish = (id: string, out: Outgoing, result: ApiResult<FeedbackDTO>) => {
    pending = null;
    if (destroyed) return;
    const stillReattaching = reattachingId() === id;
    if (result.ok) {
      // The server holds the new Anchor; show it even if the mode was left meanwhile.
      const data = result.data.id === id ? result.data : null;
      if (data !== null) {
        if (out.kind === "patch") store.applyMarkup(data);
        else store.reattach({ ...data, anchor: data.anchor ?? out.anchor });
      }
      releaseDraft(out, stillReattaching);
      if (stillReattaching) reviewMode.disable();
      sync();
      panel.notifyFeedbackChanged({ kind: "reattached", feedbackId: id });
      notice.show(REATTACH_TEXT.success);
      return;
    }
    const latest = result.current;
    if (
      out.kind === "patch" &&
      result.kind === "conflict" &&
      latest !== undefined &&
      latest.id === id &&
      conflict !== undefined
    ) {
      // The draft stays as it is while the reviewer chooses (Req 20.9).
      if (stillReattaching) showConflict(id, out, latest);
      else releaseDraft(out, false);
      return;
    }
    releaseDraft(out, false);
    // Stay in reattach mode so the User can pick another element or press Escape (Req 28.9).
    if (stillReattaching) notice.show(REATTACH_TEXT.failed(result.message), "error");
  };

  const send = (id: string, out: Outgoing) => {
    pending = id;
    let request: Promise<ApiResult<FeedbackDTO>>;
    try {
      if (out.kind === "anchor") request = api.reattach(id, out.anchor);
      else if (api.patchMarkup !== undefined) request = api.patchMarkup(id, out.patch);
      else
        request = Promise.resolve({
          ok: false,
          kind: "server",
          message: REATTACH_TEXT.unavailable,
        });
    } catch (e) {
      request = Promise.reject(e instanceof Error ? e : new Error(String(e)));
    }
    void withTimeout(request, timeoutMs).then((result) => finish(id, out, result));
  };

  const enter = (t: Target) => {
    options.beforeStart?.();
    notice.hide();
    chosen = t;
    reviewMode.startReattach(t.id);
    sync();
  };

  const flow: ReattachFlow = {
    indicator,
    get itemIndex() {
      return current()?.index ?? null;
    },
    start(feedbackId) {
      if (destroyed || typeof feedbackId !== "string") return;
      if (titleOf(feedbackId) === null || store.located.has(feedbackId)) return;
      enter({ id: feedbackId, index: null });
    },
    startItem(feedbackId, itemIndex) {
      if (destroyed || typeof feedbackId !== "string") return;
      if (!Number.isInteger(itemIndex) || itemIndex < 0) return;
      const feedback = feedbackOf(feedbackId);
      const items = store.itemsFor(feedbackId);
      if (feedback === null || items === null || itemIndex >= items.length) return;
      // Without a Group the only item is the Feedback itself.
      if (items.length === 1) {
        flow.start(feedbackId);
        return;
      }
      if (items[itemIndex]!.target !== null || !mayChangeMarkup(feedback)) return;
      // The Primary_Item's Anchor goes in `anchor`, so it must be sendable.
      if (itemIndex !== 0 && items[0]!.anchor === null) return;
      enter({ id: feedbackId, index: itemIndex });
    },
    select(target, clientX, clientY) {
      const t = current();
      if (destroyed || t === null || pending !== null) return;
      const anchor = generateAnchor(target, clientX, clientY, { isExcluded });
      if (!anchor.ok) {
        notice.show(SELECTION_ERROR_MESSAGE, "error");
        return;
      }
      const out = outgoingFor(t, anchor.value, null, false);
      if (out === null) {
        notice.show(REATTACH_TEXT.failed(REATTACH_TEXT.unavailable), "error");
        return;
      }
      notice.hide();
      send(t.id, out);
    },
    canRepaint,
    onDone(ctx) {
      if (ctx.mode.kind !== "reattach" || !isPaintingTool(ctx.tool)) return;
      void flow.repaint();
    },
    async repaint() {
      const repaint = options.repaint;
      const t = current();
      if (repaint === undefined || t === null || pending !== null || !canRepaint(t.id)) return null;
      const { draft, surface } = repaint;
      const before = draft.snapshot();
      pending = t.id;
      // Fix the region while the shape is computed and sent, as Done does for the Composer.
      surface?.setSuspended(true);
      let result: BuildResult;
      try {
        result = await build(before, repaint.builder);
      } catch {
        result = { ok: false, reason: "too_complex" };
      }
      pending = null;
      const now = current();
      if (
        destroyed ||
        now === null ||
        now.id !== t.id ||
        now.index !== t.index ||
        !sameSnapshot(before, draft.snapshot())
      ) {
        surface?.setSuspended(false);
        return null;
      }
      if (!result.ok) {
        // Each refusal keeps the draft and reattach mode (Req 3.2, 3.6, 18.3, gap 4).
        surface?.setSuspended(false);
        notice.show(DONE_MESSAGES[result.reason], result.reason === "empty" ? "info" : "error");
        return result;
      }
      const out = outgoingFor(t, result.anchor, result.area, true);
      if (out === null) {
        surface?.setSuspended(false);
        notice.show(REATTACH_TEXT.failed(REATTACH_TEXT.unavailable), "error");
        return result;
      }
      notice.hide();
      send(t.id, out);
      return result;
    },
    sync,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      chosen = null;
      indicator.remove();
    },
  };
  return flow;
}
