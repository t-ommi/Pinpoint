// Confirmation dialog inside the Pinpoint_UI_Root, used for Edit_Confirmation and
// Delete_Confirmation in the In_Page_Panel (Req 13.12, 13.13, 14.10, 16.6). It renders a
// `role="alertdialog"` with `aria-modal` over an interactive backdrop, traps Tab focus, closes on
// cancel or Escape and returns focus to the opener. Confirm resolves the result once and then
// keeps both buttons disabled until the caller calls `settle()` after its request finished, so
// one confirmation sends at most one request. Text reaches the DOM only through `textContent`.
import { el } from "./dom";
import {
  CONFIRM_ACTIONS_CLASS,
  CONFIRM_BACKDROP_CLASS,
  CONFIRM_CLASS,
  CONFIRM_DESTRUCTIVE_CLASS,
  INTERACTIVE_CLASS,
} from "./styles";
import type { UiRoot } from "./ui-root";

export interface ConfirmOptions {
  readonly title: string;
  readonly message: string;
  readonly confirmLabel: string;
  readonly cancelLabel?: string;
  /** Styles the confirm button with the danger color (deletions). */
  readonly destructive?: boolean;
  /** Element that gets focus back on close. Defaults to the element focused at open time. */
  readonly returnFocus?: HTMLElement | null;
}

export interface ConfirmDialog {
  /**
   * Resolves once: `true` on the first confirm, `false` on cancel, Escape or `settle()` before
   * a choice. After `true` the dialog stays open with its buttons disabled until `settle()`.
   */
  readonly result: Promise<boolean>;
  /** True from confirm until `settle()`. */
  readonly pending: boolean;
  readonly isOpen: boolean;
  /** Closes the dialog, removes it and returns focus to the opener. Idempotent. */
  settle(): void;
}

let sequence = 0;

/** Element focused right now, looking through the UiRoot shadow root. */
function currentFocus(ui: UiRoot): HTMLElement | null {
  const inner = ui.shadow.activeElement;
  if (inner instanceof ui.doc.defaultView!.HTMLElement) return inner;
  const outer = ui.doc.activeElement;
  return outer instanceof ui.doc.defaultView!.HTMLElement && outer !== ui.doc.body ? outer : null;
}

export function openConfirm(ui: UiRoot, options: ConfirmOptions): ConfirmDialog {
  const doc = ui.doc;
  const view = doc.defaultView!;
  const id = `pp-confirm-${++sequence}`;
  const opener = options.returnFocus !== undefined ? options.returnFocus : currentFocus(ui);

  const cancelButton = el(doc, "button", {
    text: options.cancelLabel ?? "Cancel",
    attrs: { type: "button", "data-role": "cancel" },
  });
  const confirmButton = el(doc, "button", {
    text: options.confirmLabel,
    className: options.destructive === true ? CONFIRM_DESTRUCTIVE_CLASS : undefined,
    attrs: { type: "button", "data-role": "confirm" },
  });
  const dialog = el(
    doc,
    "div",
    {
      className: CONFIRM_CLASS,
      attrs: {
        role: "alertdialog",
        "aria-modal": "true",
        "aria-labelledby": `${id}-title`,
        "aria-describedby": `${id}-message`,
        tabindex: "-1",
      },
    },
    [
      el(doc, "h2", { text: options.title, attrs: { id: `${id}-title` } }),
      el(doc, "p", { text: options.message, attrs: { id: `${id}-message` } }),
      el(doc, "div", { className: CONFIRM_ACTIONS_CLASS }, [cancelButton, confirmButton]),
    ],
  );
  const backdrop = el(doc, "div", { className: `${CONFIRM_BACKDROP_CLASS} ${INTERACTIVE_CLASS}` }, [
    dialog,
  ]);
  ui.shadow.appendChild(backdrop);

  let resolve!: (value: boolean) => void;
  const result = new Promise<boolean>((r) => (resolve = r));
  let decided = false;
  let pending = false;
  let open = true;
  const listeners = new AbortController();

  function decide(value: boolean): void {
    if (decided) return;
    decided = true;
    resolve(value);
  }

  function focusables(): HTMLElement[] {
    return [cancelButton, confirmButton].filter((b) => !b.disabled);
  }

  function cancel(): void {
    if (!open || pending) return;
    decide(false);
    handle.settle();
  }

  function confirm(): void {
    if (!open || pending || decided) return;
    pending = true;
    confirmButton.disabled = true;
    cancelButton.disabled = true;
    dialog.setAttribute("aria-busy", "true");
    dialog.focus({ preventScroll: true });
    decide(true);
  }

  // Window capture runs before the ReviewModeController's document listener, so Escape closes
  // the dialog without also turning Review_Mode off.
  function onKeydown(event: KeyboardEvent): void {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopImmediatePropagation();
      cancel();
      return;
    }
    if (event.key !== "Tab") return;
    event.preventDefault();
    const list = focusables();
    if (list.length === 0) {
      dialog.focus({ preventScroll: true });
      return;
    }
    const active = ui.shadow.activeElement as HTMLElement | null;
    const index = active === null ? -1 : list.indexOf(active);
    const next = event.shiftKey
      ? index <= 0
        ? list[list.length - 1]!
        : list[index - 1]!
      : index === -1 || index === list.length - 1
        ? list[0]!
        : list[index + 1]!;
    next.focus({ preventScroll: true });
  }

  view.addEventListener("keydown", onKeydown, { capture: true, signal: listeners.signal });
  cancelButton.addEventListener("click", cancel);
  confirmButton.addEventListener("click", confirm);

  const handle: ConfirmDialog = {
    result,
    get pending() {
      return pending;
    },
    get isOpen() {
      return open;
    },
    settle() {
      if (!open) return;
      open = false;
      pending = false;
      decide(false);
      listeners.abort();
      backdrop.remove();
      if (opener !== null && opener.isConnected) opener.focus({ preventScroll: true });
    },
  };

  cancelButton.focus({ preventScroll: true });
  return handle;
}
