// Composer: the feedback form shown beside the selected element (Req 16, 29.9). It lives in the
// Pinpoint_UI_Root, validates with the shared ComposerInputSchema, submits through the ApiClient
// Host_Interface, traps Tab focus while open and returns focus to the selected element on close.
// User text reaches the DOM only through form control values and `textContent` (Req 31.6).
import {
  CATEGORIES,
  ComposerInputSchema,
  PRIORITIES,
  SelectablePrioritySchema,
  type EnvironmentSnapshot,
  LIMITS,
  type Anchor,
  type AreaV1,
  type Category,
  type GroupV1,
  splitFeedbackText,
  type FeedbackDTO,
} from "@pinpoint/shared";
import type { Rect } from "./anchor-generator";
import { el } from "./dom";
import { collectEnvironment } from "./environment-collector";
import type { ApiClient, ApiErrorKind, ApiResult } from "./hosts";
import {
  COMPOSER_ACTIONS_CLASS,
  COMPOSER_CLASS,
  COMPOSER_ERROR_CLASS,
  COMPOSER_FIELD_CLASS,
  COMPOSER_HINT_CLASS,
  COMPOSER_STATUS_CLASS,
  INTERACTIVE_CLASS,
} from "./styles";
import type { UiRoot } from "./ui-root";

/** Gap between the Composer and the element, and minimum distance to the viewport edges. */
export const COMPOSER_MARGIN_PX = 8;
export const DEFAULT_CATEGORY: Category = "Other";
/** The Priority selected when the Composer opens; it blocks submission (Req 5.3, 5.4). */
export const DEFAULT_PRIORITY = "None";
export const PRIORITY_ERROR_MESSAGE = "Choose a Priority (Low, Medium, High or Urgent).";

export interface Size {
  readonly width: number;
  readonly height: number;
}

export interface Position {
  readonly left: number;
  readonly top: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

/**
 * Places a box of `size` next to `rect`, trying right, left, below and above in that order, and
 * clamps it into the viewport with an 8 px margin (Req 16.1). Pure. When the box fits within the
 * viewport minus the margins, the result lies entirely inside that area.
 */
export function placeBeside(rect: Rect, size: Size, viewport: Size): Position {
  const m = COMPOSER_MARGIN_PX;
  const maxLeft = viewport.width - m - size.width;
  const maxTop = viewport.height - m - size.height;
  const fit = (left: number, top: number): Position => ({
    left: clamp(left, m, maxLeft),
    top: clamp(top, m, maxTop),
  });
  const right = rect.left + rect.width + m;
  if (right <= maxLeft) return fit(right, rect.top);
  const left = rect.left - m - size.width;
  if (left >= m) return fit(left, rect.top);
  const below = rect.top + rect.height + m;
  if (below <= maxTop) return fit(rect.left, below);
  const above = rect.top - m - size.height;
  if (above >= m) return fit(rect.left, above);
  return fit(right, rect.top);
}

/** Most characters the Feedback field accepts, so the body (at most the whole text) fits. */
export const FEEDBACK_TEXT_MAX = LIMITS.feedbackBody.max;

/** Message naming the violated limit, or null when the text is within it (Req 16.9). */
function textMessage(value: string): string | null {
  const length = Array.from(value.trim()).length;
  if (length === 0) return `Feedback is required (1 to ${FEEDBACK_TEXT_MAX} characters).`;
  if (length > FEEDBACK_TEXT_MAX) {
    return `Feedback must be at most ${FEEDBACK_TEXT_MAX} characters (currently ${length}).`;
  }
  return null;
}

/** Message for a failed submission, naming the reason (Req 16.6). */
export function failureMessage(kind: ApiErrorKind, detail: string): string {
  switch (kind) {
    case "timeout":
      return "The request timed out. Try again.";
    case "network":
      return "Network error. Check your connection and try again.";
    case "unauthorized":
      return "Your session has ended. Sign in and try again.";
    case "forbidden":
      return "You do not have permission to add feedback to this project.";
    case "rate_limited":
      return "Too many requests. Wait a moment and try again.";
    case "server":
      return "The server could not save the feedback. Try again.";
    default:
      return `The feedback was not saved: ${detail}`;
  }
}

export interface ComposerOptions {
  ui: UiRoot;
  api: Pick<ApiClient, "createFeedback">;
  /** Called with the Feedback the API created, after the Composer closed (Req 16.5). */
  onCreated: (feedback: FeedbackDTO) => void;
}

/** A Composer opened for Markup or a Group rather than a clicked element (annotation-tools). */
export interface OpenForInput {
  /** The Markup bounding box in viewport px; the Composer is placed beside it (Req 3.1, 16.4). */
  readonly rect: Rect;
  /** The Reference_Anchor, or the Primary_Item's Anchor for a Group. */
  readonly anchor: Anchor;
  /** Sent with `createFeedback` when present (Req 3.5). */
  readonly area?: AreaV1;
  /** Group_Items 2 to n, sent with `createFeedback` when present (Req 16.5). */
  readonly group?: GroupV1;
  /** Receives focus when the Composer closes. Default: none. */
  readonly returnFocus?: Element | null;
  /**
   * The Composer closed without creating Feedback for this input (Cancel, Escape, `close`, or
   * another `open` or `openFor` took its place). The draft is still the caller's (Req 3.4).
   */
  readonly onCancel?: () => void;
  /** The API created Feedback from this input, after the global `onCreated` (Req 3.5). */
  readonly onCreated?: (feedback: FeedbackDTO) => void;
  /**
   * The create request for this input failed. The Composer stays open with its values. A
   * returned non-empty string replaces the failure message shown in the Composer (Req 16.7).
   */
  readonly onFailed?: (error: Extract<ApiResult<FeedbackDTO>, { ok: false }>) => string | void;
}

export interface Composer {
  readonly isOpen: boolean;
  /** The selected element the Composer belongs to, or null while closed or opened for Markup. */
  readonly target: Element | null;
  /**
   * Opens the Composer beside `target`. While open, moves it to the new element and swaps the
   * Anchor, keeping the entered values (Req 16.10).
   */
  open(target: Element, anchor: Anchor): void;
  /**
   * Opens the Composer beside `input.rect` for Markup or a Group. While open, swaps the payload
   * and keeps the entered values, like `open`.
   */
  openFor(input: OpenForInput): void;
  /** Closes without sending, discards the values and returns focus to the target (Req 16.7). */
  close(): void;
  /** Closes and removes the Composer element. Idempotent. */
  destroy(): void;
}

const isDisabled = (node: HTMLElement) => (node as HTMLButtonElement).disabled === true;

export function createComposer(options: ComposerOptions): Composer {
  const { ui, api, onCreated } = options;
  const doc = ui.doc;

  // One field: the first line becomes the title and the rest the body (splitFeedbackText).
  const textInput = el(doc, "textarea", {
    attrs: {
      id: "pp-composer-text",
      name: "text",
      rows: "5",
      "aria-describedby": "pp-composer-text-hint pp-composer-text-error",
    },
  });
  const textHint = el(doc, "p", {
    className: COMPOSER_HINT_CLASS,
    text: "The first line becomes the title.",
    attrs: { id: "pp-composer-text-hint" },
  });
  const textError = el(doc, "p", {
    className: COMPOSER_ERROR_CLASS,
    attrs: { id: "pp-composer-text-error" },
  });
  const categorySelect = el(
    doc,
    "select",
    { attrs: { id: "pp-composer-category", name: "category" } },
    CATEGORIES.map((c) => el(doc, "option", { text: c, attrs: { value: c } })),
  );
  const prioritySelect = el(
    doc,
    "select",
    {
      attrs: {
        id: "pp-composer-priority",
        name: "priority",
        "aria-describedby": "pp-composer-priority-error",
      },
    },
    PRIORITIES.map((p) => el(doc, "option", { text: p, attrs: { value: p } })),
  );
  const priorityError = el(doc, "p", {
    className: COMPOSER_ERROR_CLASS,
    attrs: { id: "pp-composer-priority-error" },
  });
  const status = el(doc, "p", {
    className: COMPOSER_STATUS_CLASS,
    attrs: { role: "status", "aria-live": "polite" },
  });
  const cancelButton = el(doc, "button", { text: "Cancel", attrs: { type: "button" } });
  const submitButton = el(doc, "button", { text: "Add feedback", attrs: { type: "submit" } });

  const field = (id: string, label: string, control: HTMLElement, extra: HTMLElement[] = []) =>
    el(doc, "div", { className: COMPOSER_FIELD_CLASS }, [
      el(doc, "label", { text: label, attrs: { for: id } }),
      control,
      ...extra,
    ]);

  const form = el(
    doc,
    "form",
    {
      className: `${COMPOSER_CLASS} ${INTERACTIVE_CLASS}`,
      attrs: {
        role: "dialog",
        "aria-modal": "true",
        "aria-labelledby": "pp-composer-heading",
        novalidate: "",
      },
    },
    [
      el(doc, "h2", { text: "New feedback", attrs: { id: "pp-composer-heading" } }),
      field("pp-composer-text", "Feedback", textInput, [textHint, textError]),
      field("pp-composer-category", "Category", categorySelect),
      field("pp-composer-priority", "Priority", prioritySelect, [priorityError]),
      status,
      el(doc, "div", { className: COMPOSER_ACTIONS_CLASS }, [cancelButton, submitButton]),
    ],
  );
  form.hidden = true;
  ui.shadow.appendChild(form);

  let target: Element | null = null;
  let anchor: Anchor | null = null;
  /** The `openFor` input while the Composer is open for Markup, else null. */
  let markup: OpenForInput | null = null;
  let pending = false;
  // Incremented on close, so a response for a closed Composer does not touch the new one.
  let session = 0;
  let destroyed = false;

  function setTextError(message: string | null): void {
    textError.textContent = message ?? "";
    if (message === null) textInput.removeAttribute("aria-invalid");
    else textInput.setAttribute("aria-invalid", "true");
  }

  function setPriorityError(message: string | null): void {
    priorityError.textContent = message ?? "";
    if (message === null) prioritySelect.removeAttribute("aria-invalid");
    else prioritySelect.setAttribute("aria-invalid", "true");
  }

  function reset(): void {
    form.reset();
    textInput.value = "";
    categorySelect.value = DEFAULT_CATEGORY;
    prioritySelect.value = DEFAULT_PRIORITY;
    setTextError(null);
    setPriorityError(null);
    status.textContent = "";
    pending = false;
    submitButton.disabled = false;
  }

  /** Ends the current Markup input without creating Feedback, telling its owner (Req 3.4). */
  function releaseMarkup(): void {
    const released = markup;
    markup = null;
    released?.onCancel?.();
  }

  /** Closes and returns focus. `cancelled` is false after a successful submission. */
  function closeComposer(cancelled: boolean): void {
    if (destroyed || form.hidden) return;
    const previous = markup !== null ? (markup.returnFocus ?? null) : target;
    session++;
    form.hidden = true;
    reset();
    target = null;
    anchor = null;
    if (cancelled) releaseMarkup();
    else markup = null;
    returnFocus(previous);
  }

  function position(): void {
    const rect = markup?.rect ?? target?.getBoundingClientRect();
    if (rect === undefined) return;
    const view = doc.defaultView;
    const box = form.getBoundingClientRect();
    const place = placeBeside(
      rect,
      { width: box.width, height: box.height },
      { width: view?.innerWidth ?? 0, height: view?.innerHeight ?? 0 },
    );
    form.style.left = `${Math.round(place.left)}px`;
    form.style.top = `${Math.round(place.top)}px`;
  }

  /** Focuses the selected element, making it programmatically focusable if needed (Req 16.7). */
  function returnFocus(node: Element | null): void {
    if (node === null || !node.isConnected) return;
    const h = node as HTMLElement;
    if (typeof h.focus !== "function") return;
    h.focus({ preventScroll: true });
    if (doc.activeElement === h || h.hasAttribute("tabindex")) return;
    h.setAttribute("tabindex", "-1");
    h.addEventListener("blur", () => h.removeAttribute("tabindex"), { once: true });
    h.focus({ preventScroll: true });
  }

  function focusables(): HTMLElement[] {
    return [textInput, categorySelect, prioritySelect, cancelButton, submitButton].filter(
      (n) => !isDisabled(n),
    );
  }

  function onKeydown(event: KeyboardEvent): void {
    if (event.key === "Escape") {
      // Normally consumed by the ReviewModeController first; this covers Review_Mode off.
      if (composer.isOpen) {
        event.preventDefault();
        composer.close();
      }
      return;
    }
    if (event.key !== "Tab") return;
    const list = focusables();
    if (list.length === 0) return;
    const first = list[0]!;
    const last = list[list.length - 1]!;
    const active = ui.shadow.activeElement;
    const inside = list.includes(active as HTMLElement);
    if (event.shiftKey && (active === first || !inside)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || !inside)) {
      event.preventDefault();
      first.focus();
    }
  }

  async function submit(): Promise<void> {
    if (pending || anchor === null) return;
    setTextError(null);
    setPriorityError(null);
    status.textContent = "";
    const message = textMessage(textInput.value);
    const priority = SelectablePrioritySchema.safeParse(prioritySelect.value);
    if (message !== null) setTextError(message);
    if (!priority.success) setPriorityError(PRIORITY_ERROR_MESSAGE);
    if (message !== null) {
      textInput.focus();
      return;
    }
    if (!priority.success) {
      prioritySelect.focus();
      return;
    }
    // Within FEEDBACK_TEXT_MAX, the split always fits the title and body limits.
    const parsed = ComposerInputSchema.safeParse({
      ...splitFeedbackText(textInput.value),
      category: categorySelect.value,
    });
    if (!parsed.success) {
      categorySelect.focus();
      return;
    }
    const mine = session;
    const submitAnchor = anchor;
    const sent = markup;
    pending = true;
    submitButton.disabled = true;
    status.textContent = "Sending feedback…";
    let result: ApiResult<FeedbackDTO>;
    try {
      // Collected right after validation, so viewport and scroll reflect the moment of submission
      // (Req 1.1, 1.2). A collector failure sends the Feedback without an Environment_Snapshot.
      const view = doc.defaultView;
      let environment: EnvironmentSnapshot | undefined;
      if (view !== null) {
        try {
          environment = await collectEnvironment(view);
        } catch {
          environment = undefined;
        }
      }
      result = await api.createFeedback({
        pageUrl: doc.location.href,
        title: parsed.data.title,
        body: parsed.data.body,
        category: parsed.data.category,
        priority: priority.data,
        ...(environment ? { environment } : {}),
        anchor: submitAnchor,
        ...(sent?.area !== undefined ? { area: sent.area } : {}),
        ...(sent?.group !== undefined ? { group: sent.group } : {}),
      });
    } catch (e) {
      result = { ok: false, kind: "network", message: e instanceof Error ? e.message : String(e) };
    }
    if (destroyed) return;
    if (result.ok) {
      // The Markup was submitted, so closing does not hand it back as cancelled.
      // Markup that took its place while the request was pending was not sent, so it is.
      if (mine === session) closeComposer(markup !== sent);
      onCreated(result.data);
      sent?.onCreated?.(result.data);
      return;
    }
    if (mine !== session) return;
    pending = false;
    submitButton.disabled = false;
    const custom = sent !== null && markup === sent ? sent.onFailed?.(result) : undefined;
    status.textContent =
      typeof custom === "string" && custom !== ""
        ? custom
        : failureMessage(result.kind, result.message);
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void submit();
  });
  form.addEventListener("keydown", onKeydown);
  cancelButton.addEventListener("click", () => composer.close());

  const composer: Composer = {
    get isOpen() {
      return !destroyed && !form.hidden;
    },
    get target() {
      return composer.isOpen ? target : null;
    },
    open(next, nextAnchor) {
      if (destroyed) return;
      const wasOpen = !form.hidden;
      releaseMarkup();
      target = next;
      anchor = nextAnchor;
      if (!wasOpen) {
        reset();
        form.hidden = false;
      }
      position();
      textInput.focus();
    },
    openFor(input) {
      if (destroyed) return;
      const wasOpen = !form.hidden;
      if (markup !== input) releaseMarkup();
      target = null;
      anchor = input.anchor;
      markup = input;
      if (!wasOpen) {
        reset();
        form.hidden = false;
      }
      position();
      textInput.focus();
    },
    close() {
      closeComposer(true);
    },
    destroy() {
      if (destroyed) return;
      session++;
      form.hidden = true;
      target = null;
      anchor = null;
      markup = null;
      destroyed = true;
      form.remove();
    },
  };
  return composer;
}
