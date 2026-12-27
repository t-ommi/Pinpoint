// @vitest-environment jsdom
// Basic thread view behavior (Req 19.6, 19.7, 19.8, 20.6, 20.9). Fuller Dashboard component
// tests are in task 14.10. `fetch` is replaced with a stub server for each test.
import type { FeedbackDTO, ReplyDTO } from "@pinpoint/shared";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveRegionProvider } from "@/components/ui-state";
import { ThreadView } from "./thread-view";
import { THREAD_POLL_INTERVAL_MS, useVisiblePolling } from "./use-visible-polling";

const PID = "11111111-1111-4111-8111-111111111111";
const FID = "22222222-2222-4222-8222-222222222222";

const feedback: FeedbackDTO = {
  id: FID,
  projectId: PID,
  pageId: "33333333-3333-4333-8333-333333333333",
  canonicalUrl: "https://site.test/pricing",
  authorId: "44444444-4444-4444-8444-444444444444",
  authorName: "Ada",
  title: "Button is cut off",
  body: "<b>not bold</b>",
  category: "Bug",
  status: "Open",
  anchor: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  resolvedAt: null,
  priority: "None",
  environment: null,
  pinNumber: 1,
  contentVersion: 1,
  editedAt: null,
  replyCount: 1,
};
const reply: ReplyDTO = {
  id: "55555555-5555-4555-8555-555555555555",
  feedbackId: FID,
  authorId: feedback.authorId,
  authorName: "Ada",
  body: "<script>alert(1)</script>",
  createdAt: "2026-01-02T00:00:00.000Z",
  contentVersion: 1,
  editedAt: null,
};

const jsonResponse = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function renderThread(role: "Owner" | "Member" | "Reviewer") {
  return render(
    <LiveRegionProvider>
      <ThreadView projectId={PID} role={role} initialFeedback={feedback} initialReplies={[reply]} />
    </LiveRegionProvider>,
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
  vi.useRealTimers();
});

describe("ThreadView", () => {
  it("renders bodies as literal text and links to the review workspace", () => {
    renderThread("Member");
    expect(screen.getByText("<b>not bold</b>")).toBeTruthy();
    expect(screen.getByText("<script>alert(1)</script>")).toBeTruthy();
    const link = screen.getByRole("link", { name: "Open in review workspace" });
    const url = new URL(link.getAttribute("href") ?? "", "https://app.test");
    expect(url.pathname).toBe(`/projects/${PID}/review`);
    expect(url.searchParams.get("page")).toBe(feedback.canonicalUrl);
    expect(url.searchParams.get("thread")).toBe(FID);
  });

  it("shows a Reviewer the Status as text with no Status control", () => {
    renderThread("Reviewer");
    expect(screen.queryByLabelText("Status")).toBeNull();
    expect(screen.getByText("Open")).toBeTruthy();
  });

  it("restores the saved Status when the change fails", async () => {
    fetchMock.mockResolvedValue(jsonResponse(500, { error: { code: "internal", message: "x" } }));
    renderThread("Member");
    const select = screen.getByLabelText("Status") as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "Resolved" } });
    expect(select.value).toBe("Resolved");
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/Status change/));
    expect(select.value).toBe("Open");
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/projects/${PID}/feedback/${FID}`,
      expect.objectContaining({ method: "PATCH", body: JSON.stringify({ status: "Resolved" }) }),
    );
  });

  it("keeps the reply text and adds no Reply when posting fails", async () => {
    fetchMock.mockResolvedValue(jsonResponse(500, { error: { code: "internal", message: "x" } }));
    renderThread("Reviewer");
    const input = screen.getByLabelText("Reply") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "Agreed" } });
    fireEvent.click(screen.getByRole("button", { name: "Post reply" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/not saved/));
    expect(input.value).toBe("Agreed");
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
  });

  it("clears the input and shows the new Reply after a 201", async () => {
    const created: ReplyDTO = { ...reply, id: "66666666-6666-4666-8666-666666666666", body: "Ok" };
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") return jsonResponse(201, created);
      if (url.endsWith("/replies")) return jsonResponse(200, { items: [reply, created] });
      return jsonResponse(200, feedback);
    });
    renderThread("Reviewer");
    const input = screen.getByLabelText("Reply") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "Ok" } });
    fireEvent.click(screen.getByRole("button", { name: "Post reply" }));
    await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(2));
    expect(input.value).toBe("");
  });
});

describe("useVisiblePolling", () => {
  function Poller({ onPoll }: { onPoll: () => void }) {
    useVisiblePolling(onPoll);
    return null;
  }
  const setVisibility = (state: DocumentVisibilityState) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
    document.dispatchEvent(new Event("visibilitychange"));
  };

  it("polls every 30 seconds only while the tab is visible", () => {
    vi.useFakeTimers();
    setVisibility("visible");
    const onPoll = vi.fn();
    render(<Poller onPoll={onPoll} />);
    act(() => void vi.advanceTimersByTime(THREAD_POLL_INTERVAL_MS - 1));
    expect(onPoll).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(1));
    expect(onPoll).toHaveBeenCalledTimes(1);
    act(() => setVisibility("hidden"));
    act(() => void vi.advanceTimersByTime(THREAD_POLL_INTERVAL_MS * 3));
    expect(onPoll).toHaveBeenCalledTimes(1);
    act(() => setVisibility("visible"));
    act(() => void vi.advanceTimersByTime(THREAD_POLL_INTERVAL_MS));
    expect(onPoll).toHaveBeenCalledTimes(2);
  });
});
