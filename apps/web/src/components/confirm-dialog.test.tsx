// @vitest-environment jsdom
// ConfirmDialog behavior (Req 9.3, 9.6, 13.2, 13.12, 13.13, 14.2). The jsdom <dialog> polyfill
// is in test/setup.ts.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfirmDialog } from "./confirm-dialog";

afterEach(cleanup);

/** A caller like the thread view: a delete control that opens the dialog and sends a request. */
function Harness({ request }: { request: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={triggerRef} type="button" onClick={() => setOpen(true)}>
        Delete
      </button>
      <ConfirmDialog
        open={open}
        title="Delete this Feedback?"
        description="The Feedback and its Replies will be hidden from the Project."
        confirmLabel="Delete Feedback"
        confirmVariant="destructive"
        pending={pending}
        returnFocusRef={triggerRef}
        onCancel={() => setOpen(false)}
        onConfirm={async () => {
          setPending(true);
          await request();
          setPending(false);
          setOpen(false);
        }}
      />
    </>
  );
}

function openDialog() {
  const trigger = screen.getByRole("button", { name: "Delete" });
  trigger.focus();
  fireEvent.click(trigger);
  return trigger;
}

describe("ConfirmDialog", () => {
  it("sends nothing until opened and opens as a labelled modal dialog", () => {
    const request = vi.fn(async () => {});
    render(<Harness request={request} />);
    expect(screen.queryByRole("dialog")).toBeNull();

    openDialog();
    const dialog = screen.getByRole("dialog", { name: "Delete this Feedback?" });
    expect((dialog as HTMLDialogElement).open).toBe(true);
    expect(dialog.getAttribute("aria-describedby")).toBeTruthy();
    expect(screen.getByText(/will be hidden from the Project/)).toBeTruthy();
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(request).not.toHaveBeenCalled();
  });

  it("maps Escape to onCancel, closes, sends nothing and returns focus", () => {
    const request = vi.fn(async () => {});
    render(<Harness request={request} />);
    const trigger = openDialog();

    fireEvent.keyDown(document.activeElement ?? document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(request).not.toHaveBeenCalled();
  });

  it("closes on cancel without a request and returns focus to the control", () => {
    const request = vi.fn(async () => {});
    render(<Harness request={request} />);
    const trigger = openDialog();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(request).not.toHaveBeenCalled();
  });

  it("sends one request per confirmation and disables confirm while pending", async () => {
    let resolve!: () => void;
    const request = vi.fn(() => new Promise<void>((r) => (resolve = r)));
    render(<Harness request={request} />);
    openDialog();

    const confirm = screen.getByRole("button", { name: "Delete Feedback" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(request).toHaveBeenCalledTimes(1);
    expect((confirm as HTMLButtonElement).disabled).toBe(true);

    // Escape is ignored while the request is pending.
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByRole("dialog")).toBeTruthy();

    await act(async () => resolve());
    expect(screen.queryByRole("dialog")).toBeNull();

    // A new opening allows a new confirmation.
    openDialog();
    fireEvent.click(screen.getByRole("button", { name: "Delete Feedback" }));
    expect(request).toHaveBeenCalledTimes(2);
    await act(async () => resolve());
  });
});
