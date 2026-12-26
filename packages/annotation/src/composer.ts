// Composer: the feedback form shown beside the selected element (Req 16, 29.9). It lives in the
// Pinpoint_UI_Root, validates with the shared ComposerInputSchema, submits through the ApiClient
// Host_Interface, traps Tab focus while open and returns focus to the selected element on close.
// User text reaches the DOM only through form control values and `textContent` (Req 31.6).
import {
  CATEGORIES,
  ComposerInputSchema,
  LIMITS,
  type Anchor,
  type Category,
  type FeedbackDTO,
} from "@pinpoint/shared";
import type { Rect } from "./anchor-generator";
import { el } from "./dom";
import type { ApiClient, ApiErrorKind, ApiResult } from "./hosts";
import {
  COMPOSER_ACTIONS_CLASS,
  COMPOSER_CLASS,
  COMPOSER_ERROR_CLASS,
  COMPOSER_FIELD_CLASS,
  COMPOSER_STATUS_CLASS,
  INTERACTIVE_CLASS,
} from "./styles";
import type { UiRoot } from "./ui-root";

/** Gap between the Composer and the element, and minimum distance to the viewport edges. */
export const COMPOSER_MARGIN_PX = 8;
export const DEFAULT_CATEGORY: Category = "Other";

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

type Field = "title" | "body";

/** Per-field message naming the violated limit (Req 16.9). */
function fieldMessage(field: Field, value: string): string {
  const label = field === "title" ? "Title" : "Description";
  const { max } = field === "title" ? LIMITS.feedbackTitle : LIMITS.feedbackBody;
  const length = value.trim().length;
  if (length === 0) return `${label} is required (1 to ${max} characters).`;
  return `${label} must be at most ${max} characters (currently ${length}).`;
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

export interface Composer {
  readonly isOpen: boolean;
  /** The selected element the Composer belongs to, or null while closed. */
  readonly target: Element | null;
  /**
   * Opens the Composer beside `target`. While open, moves it to the new element and swaps the
   * Anchor, keeping the entered values (Req 16.10).
   */
  open(target: Element, anchor: Anchor): void;
  /** Closes without sending, discards the values and returns focus to the target (Req 16.7). */
  close(): void;
  /** Closes and removes the Composer element. Idempotent. */
  destroy(): void;
}

const isDisabled = (node: HTMLElement) => (node as HTMLButtonElement).disabled === true;

export function createComposer(options: ComposerOptions): Composer {
  const { ui, api, onCreated } = options;
  const doc = ui.doc;

  const titleInput = el(doc, "input", {
    attrs: {
      id: "pp-composer-title",
      name: "title",
      type: "text",
      autocomplete: "off",
      "aria-describedby": "pp-composer-title-error",
    },
  });
  const titleError = el(doc, "p", {
    className: COMPOSER_ERROR_CLASS,
    attrs: { id: "pp-composer-title-error" },
  });
  const bodyInput = el(doc, "textarea", {
    attrs: {
      id: "pp-composer-body",
      name: "body",
      rows: "4",
      "aria-describedby": "pp-composer-body-error",
    },
  });
  const bodyError = el(doc, "p", {
    className: COMPOSER_ERROR_CLASS,
    attrs: { id: "pp-composer-body-error" },
  });
  const categorySelect = el(
    doc,
    "select",
    { attrs: { id: "pp-composer-category", name: "category" } },
    CATEGORIES.map((c) => el(doc, "option", { text: c, attrs: { value: c } })),
  );
  const status = el(doc, "p", {
    className: COMPOSER_STATUS_CLASS,
    attrs: { role: "status", "aria-live": "polite" },
  });
  const cancelButton = el(doc, "button", { text: "Cancel", attrs: { type: "button" } });
  const submitButton = el(doc, "button", { text: "Add feedback", attrs: { type: "submit" } });

  const field = (id: string, label: string, control: HTMLElement, error?: HTMLElement) =>
    el(doc, "div", { className: COMPOSER_FIELD_CLASS }, [
      el(doc, "label", { text: label, attrs: { for: id } }),
      control,
      ...(error ? [error] : []),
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
      field("pp-composer-title", "Title", titleInput, titleError),
      field("pp-composer-body", "Description", bodyInput, bodyError),
      field("pp-composer-category", "Category", categorySelect),
      status,
      el(doc, "div", { className: COMPOSER_ACTIONS_CLASS }, [cancelButton, submitButton]),
    ],
  );
  form.hidden = true;
  ui.shadow.appendChild(form);

  let target: Element | null = null;
  let anchor: Anchor | null = null;
  let pending = false;
  // Incremented on close, so a response for a closed Composer does not touch the new one.
  let session = 0;
  let destroyed = false;

  const errors: Record<Field, { input: HTMLElement; message: HTMLElement }> = {
    title: { input: titleInput, message: titleError },
    body: { input: bodyInput, message: bodyError },
  };

  function setFieldError(name: Field, message: string | null): void {
    const { input, message: node } = errors[name];
    node.textContent = message ?? "";
    if (message === null) input.removeAttribute("aria-invalid");
    else input.setAttribute("aria-invalid", "true");
  }

  function reset(): void {
    form.reset();
    titleInput.value = "";
    bodyInput.value = "";
    categorySelect.value = DEFAULT_CATEGORY;
    setFieldError("title", null);
    setFieldError("body", null);
    status.textContent = "";
    pending = false;
    submitButton.disabled = false;
  }

  function position(): void {
    if (target === null) return;
    const view = doc.defaultView;
    const box = form.getBoundingClientRect();
    const place = placeBeside(
      target.getBoundingClientRect(),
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
    return [titleInput, bodyInput, categorySelect, cancelButton, submitButton].filter(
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
    setFieldError("title", null);
    setFieldError("body", null);
    status.textContent = "";
    const parsed = ComposerInputSchema.safeParse({
      title: titleInput.value,
      body: bodyInput.value,
      category: categorySelect.value,
    });
    if (!parsed.success) {
      const invalid = new Set(parsed.error.issues.map((i) => i.path[0]));
      const order: Field[] = ["title", "body"];
      const failing = order.filter((f) => invalid.has(f));
      const values: Record<Field, string> = { title: titleInput.value, body: bodyInput.value };
      for (const f of failing) setFieldError(f, fieldMessage(f, values[f]));
      (failing[0] === undefined ? categorySelect : errors[failing[0]].input).focus();
      return;
    }
    const mine = session;
    pending = true;
    submitButton.disabled = true;
    status.textContent = "Sending feedback…";
    let result: ApiResult<FeedbackDTO>;
    try {
      result = await api.createFeedback({
        pageUrl: doc.location.href,
        title: parsed.data.title,
        body: parsed.data.body,
        category: parsed.data.category,
        anchor,
      });
    } catch (e) {
      result = { ok: false, kind: "network", message: e instanceof Error ? e.message : String(e) };
    }
    if (destroyed) return;
    if (result.ok) {
      if (mine === session) composer.close();
      onCreated(result.data);
      return;
    }
    if (mine !== session) return;
    pending = false;
    submitButton.disabled = false;
    status.textContent = failureMessage(result.kind, result.message);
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
      target = next;
      anchor = nextAnchor;
      if (!wasOpen) {
        reset();
        form.hidden = false;
      }
      position();
      titleInput.focus();
    },
    close() {
      if (destroyed || form.hidden) return;
      const previous = target;
      session++;
      form.hidden = true;
      reset();
      target = null;
      anchor = null;
      returnFocus(previous);
    },
    destroy() {
      if (destroyed) return;
      session++;
      form.hidden = true;
      target = null;
      anchor = null;
      destroyed = true;
      form.remove();
    },
  };
  return composer;
}
