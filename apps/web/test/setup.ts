// Vitest setup for apps/web. jsdom has HTMLDialogElement but no showModal() or close(), so
// component tests for <dialog> (ConfirmDialog, History_Viewer) get a small polyfill that follows
// the Chromium behavior the app relies on:
// - showModal() sets `open` and focuses the first [autofocus] or focusable descendant.
// - close() removes `open` and fires `close`.
// - Escape on the document fires a cancelable `cancel` event on the topmost modal dialog and
//   closes it unless the event is prevented.
// Node-environment tests have no DOM and skip this.

const FOCUSABLE =
  "[autofocus], button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";

if (typeof HTMLDialogElement !== "undefined" && !HTMLDialogElement.prototype.showModal) {
  const modalStack: HTMLDialogElement[] = [];

  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    if (this.open) return;
    if (!this.isConnected) throw new DOMException("Dialog is not connected", "InvalidStateError");
    this.setAttribute("open", "");
    modalStack.push(this);
    this.querySelector<HTMLElement>(FOCUSABLE)?.focus();
  };

  HTMLDialogElement.prototype.show = function show(this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };

  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement, value?: string) {
    if (!this.open) return;
    if (value !== undefined) this.returnValue = value;
    this.removeAttribute("open");
    const index = modalStack.indexOf(this);
    if (index !== -1) modalStack.splice(index, 1);
    this.dispatchEvent(new Event("close"));
  };

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    const top = modalStack.at(-1);
    if (!top) return;
    const cancel = new Event("cancel", { cancelable: true });
    if (top.dispatchEvent(cancel)) top.close();
  });
}
