// Confirmation dialog inside the Pinpoint_UI_Root (Req 13.12, 13.13, 14.10, 16.6): open, cancel,
// Escape, the Tab focus trap, focus return, pending disables confirm, one request per confirmation.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openConfirm, type ConfirmOptions } from "../src/confirm-dialog";
import { CONFIRM_DESTRUCTIVE_CLASS } from "../src/styles";
import { createUiRoot, type UiRoot } from "../src/ui-root";

const OPTIONS: ConfirmOptions = {
  title: "Delete feedback?",
  message: 'The feedback "Broken button" and its replies will be hidden from the project.',
  confirmLabel: "Delete",
  destructive: true,
};

let ui: UiRoot;
let opener: HTMLButtonElement;

beforeEach(() => {
  ui = createUiRoot(document);
  opener = document.createElement("button");
  opener.textContent = "Delete";
  ui.shadow.appendChild(opener);
  opener.focus();
});

afterEach(() => {
  ui.remove();
  document.body.innerHTML = "";
});

const dialog = () => ui.shadow.querySelector<HTMLElement>('[role="alertdialog"]');
const button = (role: "confirm" | "cancel") =>
  ui.shadow.querySelector<HTMLButtonElement>(`button[data-role="${role}"]`)!;
const active = () => ui.shadow.activeElement;

function key(key: string, shiftKey = false): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key,
    shiftKey,
    bubbles: true,
    composed: true,
    cancelable: true,
  });
  ((active() as HTMLElement | null) ?? document.body).dispatchEvent(event);
  return event;
}

describe("openConfirm", () => {
  it("renders a modal alertdialog with the title and message as plain text and focuses cancel", () => {
    const d = openConfirm(ui, { ...OPTIONS, title: "<img src=x onerror=alert(1)>" });
    const node = dialog();
    expect(node).not.toBeNull();
    expect(node!.getAttribute("aria-modal")).toBe("true");
    const title = ui.shadow.getElementById(node!.getAttribute("aria-labelledby")!)!;
    const message = ui.shadow.getElementById(node!.getAttribute("aria-describedby")!)!;
    expect(title.textContent).toBe("<img src=x onerror=alert(1)>");
    expect(node!.querySelector("img")).toBeNull();
    expect(message.textContent).toBe(OPTIONS.message);
    expect(button("confirm").textContent).toBe("Delete");
    expect(button("confirm").classList.contains(CONFIRM_DESTRUCTIVE_CLASS)).toBe(true);
    expect(active()).toBe(button("cancel"));
    expect(d.isOpen).toBe(true);
    d.settle();
  });

  it("closes on cancel, resolves false and returns focus to the opener", async () => {
    const d = openConfirm(ui, OPTIONS);
    button("cancel").click();
    await expect(d.result).resolves.toBe(false);
    expect(dialog()).toBeNull();
    expect(d.isOpen).toBe(false);
    expect(active()).toBe(opener);
  });

  it("closes on Escape before document listeners see it and returns focus", async () => {
    const onDocument = vi.fn();
    document.addEventListener("keydown", onDocument, true);
    const d = openConfirm(ui, OPTIONS);
    const event = key("Escape");
    await expect(d.result).resolves.toBe(false);
    expect(event.defaultPrevented).toBe(true);
    expect(onDocument).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();
    expect(active()).toBe(opener);
    document.removeEventListener("keydown", onDocument, true);
  });

  it("traps Tab focus between the dialog buttons", () => {
    const d = openConfirm(ui, OPTIONS);
    expect(active()).toBe(button("cancel"));
    key("Tab");
    expect(active()).toBe(button("confirm"));
    key("Tab");
    expect(active()).toBe(button("cancel"));
    key("Tab", true);
    expect(active()).toBe(button("confirm"));
    opener.focus();
    key("Tab");
    expect(active()).toBe(button("cancel"));
    d.settle();
  });

  it("keeps confirm disabled while pending and returns focus on settle", async () => {
    const d = openConfirm(ui, OPTIONS);
    button("confirm").click();
    await expect(d.result).resolves.toBe(true);
    expect(d.pending).toBe(true);
    expect(button("confirm").disabled).toBe(true);
    expect(button("cancel").disabled).toBe(true);
    key("Escape");
    expect(dialog()).not.toBeNull();
    d.settle();
    expect(d.pending).toBe(false);
    expect(dialog()).toBeNull();
    expect(active()).toBe(opener);
  });

  it("sends one request per confirmation even when confirm is activated repeatedly", async () => {
    let finish!: () => void;
    const request = vi.fn(() => new Promise<void>((r) => (finish = r)));
    const d = openConfirm(ui, OPTIONS);
    const flow = (async () => {
      if (await d.result) {
        await request();
        d.settle();
      }
    })();
    button("confirm").click();
    button("confirm").click();
    button("confirm").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await Promise.resolve();
    await Promise.resolve();
    expect(request).toHaveBeenCalledTimes(1);
    finish();
    await flow;
    expect(request).toHaveBeenCalledTimes(1);
    expect(dialog()).toBeNull();
  });

  it("sends no request when cancelled", async () => {
    const request = vi.fn();
    const d = openConfirm(ui, OPTIONS);
    key("Escape");
    if (await d.result) request();
    expect(request).not.toHaveBeenCalled();
  });
});
