// @vitest-environment jsdom
// History_Viewer examples (Req 12.9). `fetch` is replaced with a stub server for each test; the
// jsdom <dialog> polyfill is in test/setup.ts.
import type { RevisionDTO } from "@pinpoint/shared";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HistoryViewer } from "./history-viewer";

const URL = "/api/projects/p1/feedback/f1/history";

const revisions: RevisionDTO[] = [
  {
    version: 1,
    title: "Button broken",
    body: "Original body",
    category: "Bug",
    editorName: "Ada",
    savedAt: "2026-01-01T10:00:00.000Z",
  },
  {
    version: 2,
    title: "Button broken",
    body: "Second body",
    category: "Bug",
    editorName: "Ada",
    savedAt: "2026-01-02T10:00:00.000Z",
  },
  {
    version: 3,
    title: "Button <b>broken</b>",
    body: "<img src=x onerror=alert(1)> **bold**",
    category: "Bug",
    editorName: "Grace",
    savedAt: "2026-01-03T10:00:00.000Z",
  },
];

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function Harness() {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={triggerRef} type="button" onClick={() => setOpen(true)}>
        View history
      </button>
      <HistoryViewer
        open={open}
        historyUrl={URL}
        title="Feedback history"
        returnFocusRef={triggerRef}
        onClose={() => setOpen(false)}
      />
    </>
  );
}

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function openViewer() {
  const trigger = screen.getByRole("button", { name: "View history" });
  trigger.focus();
  fireEvent.click(trigger);
  return trigger;
}

describe("HistoryViewer", () => {
  it("lists Revisions newest first with Current and Original labels, editor and time", async () => {
    // Served oldest first, as the API orders them (Req 12.3).
    fetchMock.mockResolvedValue(jsonResponse(200, { items: revisions }));
    render(<Harness />);
    expect(fetchMock).not.toHaveBeenCalled();

    openViewer();
    const dialog = screen.getByRole("dialog", { name: "Feedback history" });
    await waitFor(() => expect(within(dialog).getAllByRole("listitem")).toHaveLength(3));
    expect(fetchMock.mock.calls[0]![0]).toBe(URL);

    const items = within(dialog).getAllByRole("listitem");
    expect(items.map((li) => li.getAttribute("aria-label"))).toEqual([
      "Version 3, Current",
      "Version 2",
      "Version 1, Original",
    ]);
    expect(within(items[0]!).getByText("Grace")).toBeTruthy();
    const time = items[0]!.querySelector("time")!;
    expect(time.getAttribute("dateTime")).toBe("2026-01-03T10:00:00.000Z");
    expect(time.textContent).toBe("Jan 3, 2026, 10:00 AM UTC");
    expect(within(items[2]!).getByText("Original body")).toBeTruthy();
    expect(within(items[1]!).queryByText("Current")).toBeNull();
  });

  it("shows content as plain text without rendering HTML or markdown", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { items: revisions }));
    render(<Harness />);
    openViewer();
    const dialog = await screen.findByRole("dialog");
    const body = await within(dialog).findByText("<img src=x onerror=alert(1)> **bold**");
    expect(body.querySelector("img")).toBeNull();
    expect(within(dialog).getByText("Button <b>broken</b>").querySelector("b")).toBeNull();
  });

  it("labels a single Revision both Current and Original", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { items: [revisions[0]] }));
    render(<Harness />);
    openViewer();
    const item = await screen.findByRole("listitem");
    expect(item.getAttribute("aria-label")).toBe("Version 1, Current, Original");
  });

  it("shows an error with retry when loading fails", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(500, { error: { code: "internal", message: "x" } }),
    );
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { items: revisions }));
    render(<Harness />);
    openViewer();
    expect((await screen.findByRole("alert")).textContent).toMatch(/history could not be loaded/);

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(3));
  });

  it("closes on Escape and on Close, returning focus to the control", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(200, { items: revisions }));
    render(<Harness />);
    let trigger = openViewer();
    await screen.findAllByRole("listitem");

    fireEvent.keyDown(document.activeElement ?? document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);

    trigger = openViewer();
    await screen.findAllByRole("listitem");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});
