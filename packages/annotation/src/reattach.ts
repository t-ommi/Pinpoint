// Reattach flow (Req 28.3 to 28.9). While Review_Mode is in reattach mode for one Feedback, an
// indicator inside the Pinpoint_UI_Root names that Feedback, and the next host element selection
// builds a new Anchor and sends only that Anchor through `api.reattach`, without the Composer.
// Escape (handled by the ReviewModeController) turns Review_Mode off without a request.
import type { Anchor, FeedbackDTO } from "@pinpoint/shared";
import { generateAnchor } from "./anchor-generator";
import { el } from "./dom";
import type { FeedbackStore } from "./feedback-store";
import type { ApiClient, ApiResult, PanelHost } from "./hosts";
import { SELECTION_ERROR_MESSAGE, type Notice } from "./notice";
import type { ReviewModeController } from "./review-mode";
import { REATTACH_INDICATOR_CLASS } from "./styles";
import type { UiRoot } from "./ui-root";

/** A reattach request without a response in this time counts as failed (Req 28.9, assumed). */
export const REATTACH_TIMEOUT_MS = 10_000;

export const REATTACH_TEXT = {
  indicator: (title: string) =>
    `Reattaching "${title}". Select the element for this feedback, or press Escape to cancel.`,
  success: "Feedback reattached.",
  failed: (message: string) =>
    `Reattach failed. ${message} Select another element or press Escape.`.replace(/\s+/g, " "),
  timeout: "No response within 10 seconds.",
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

export interface ReattachFlowOptions {
  ui: UiRoot;
  api: Pick<ApiClient, "reattach">;
  panel: Pick<PanelHost, "notifyFeedbackChanged">;
  store: FeedbackStore<Element>;
  reviewMode: ReviewModeController;
  notice: Notice;
  isExcluded: (node: Node) => boolean;
  /** Closes the Composer and clears the thread selection before reattach mode starts. */
  beforeStart?: () => void;
  timeoutMs?: number;
}

export interface ReattachFlow {
  readonly indicator: HTMLElement;
  /** Enters reattach mode for an Unlocated_Feedback of the current Page; ignores other ids. */
  start(feedbackId: string): void;
  /** A host element selection while in reattach mode. */
  select(target: Element, clientX: number, clientY: number): void;
  /** Keeps the indicator in sync with the Review_Mode state. */
  sync(): void;
  destroy(): void;
}

export function createReattachFlow(options: ReattachFlowOptions): ReattachFlow {
  const { ui, api, panel, store, reviewMode, notice, isExcluded } = options;
  const timeoutMs = options.timeoutMs ?? REATTACH_TIMEOUT_MS;
  const indicator = el(ui.doc, "div", {
    className: REATTACH_INDICATOR_CLASS,
    attrs: { role: "status", "aria-live": "polite" },
  });
  indicator.hidden = true;
  ui.shadow.appendChild(indicator);
  // One request at a time; a newer start or destroy makes older responses stale for the mode.
  let pending: string | null = null;
  let destroyed = false;

  const reattachingId = (): string | null =>
    reviewMode.state.kind === "reattach" ? reviewMode.state.feedbackId : null;

  const titleOf = (id: string): string | null =>
    store.items().find((i) => i.feedback.id === id)?.feedback.title ?? null;

  const sync = () => {
    const id = reattachingId();
    const title = id === null ? null : titleOf(id);
    if (title === null) {
      indicator.hidden = true;
      indicator.textContent = "";
      return;
    }
    indicator.textContent = REATTACH_TEXT.indicator(title);
    indicator.hidden = false;
  };

  const finish = (id: string, anchor: Anchor, result: ApiResult<FeedbackDTO>) => {
    pending = null;
    if (destroyed) return;
    const stillReattaching = reattachingId() === id;
    if (result.ok) {
      // The server holds the new Anchor; show it even if the mode was left meanwhile.
      const data = result.data.id === id ? result.data : null;
      if (data !== null) store.reattach({ ...data, anchor: data.anchor ?? anchor });
      if (stillReattaching) reviewMode.disable();
      sync();
      panel.notifyFeedbackChanged({ kind: "reattached", feedbackId: id });
      notice.show(REATTACH_TEXT.success);
      return;
    }
    // Stay in reattach mode so the User can pick another element or press Escape (Req 28.9).
    if (stillReattaching) notice.show(REATTACH_TEXT.failed(result.message), "error");
  };

  return {
    indicator,
    start(feedbackId) {
      if (destroyed || typeof feedbackId !== "string") return;
      if (titleOf(feedbackId) === null || store.located.has(feedbackId)) return;
      options.beforeStart?.();
      notice.hide();
      reviewMode.startReattach(feedbackId);
      sync();
    },
    select(target, clientX, clientY) {
      const id = reattachingId();
      if (destroyed || id === null || pending !== null) return;
      const anchor = generateAnchor(target, clientX, clientY, { isExcluded });
      if (!anchor.ok) {
        notice.show(SELECTION_ERROR_MESSAGE, "error");
        return;
      }
      notice.hide();
      pending = id;
      const value = anchor.value;
      let request: Promise<ApiResult<FeedbackDTO>>;
      try {
        request = api.reattach(id, value);
      } catch (e) {
        request = Promise.reject(e instanceof Error ? e : new Error(String(e)));
      }
      void withTimeout(request, timeoutMs).then((result) => finish(id, value, result));
    },
    sync,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      indicator.remove();
    },
  };
}
