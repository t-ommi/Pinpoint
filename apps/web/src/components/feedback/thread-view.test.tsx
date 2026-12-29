// @vitest-environment jsdom
// Basic thread view behavior (Req 19.6, 19.7, 19.8, 20.6, 20.9). Fuller Dashboard component
// tests are in task 14.10. `fetch` is replaced with a stub server for each test.
import type { FeedbackDTO, ReplyDTO, Role } from "@pinpoint/shared";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveRegionProvider } from "@/components/ui-state";
import { ThreadView } from "./thread-view";
import { THREAD_POLL_INTERVAL_MS, useVisiblePolling } from "./use-visible-polling";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/projects/p/feedback",
}));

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

function renderThread(
  role: Role,
  options: {
    userId?: string;
    feedback?: FeedbackDTO;
    replies?: ReplyDTO[];
    variant?: "page" | "sidebar";
  } = {},
) {
  return render(
    <LiveRegionProvider>
      <ThreadView
        projectId={PID}
        role={role}
        userId={options.userId}
        variant={options.variant}
        initialFeedback={options.feedback ?? feedback}
        initialReplies={options.replies ?? [reply]}
      />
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

describe("ThreadView Priority, Environment and Recreate", () => {
  it("shows the Priority control to a Member and reverts it when the change fails", async () => {
    fetchMock.mockResolvedValue(jsonResponse(500, { error: { code: "internal", message: "x" } }));
    renderThread("Member");
    const select = screen.getByLabelText("Priority") as HTMLSelectElement;
    expect(select.value).toBe("None");
    fireEvent.change(select, { target: { value: "High" } });
    expect(select.value).toBe("High");
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/Priority change/));
    expect(select.value).toBe("None");
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/projects/${PID}/feedback/${FID}`,
      expect.objectContaining({ method: "PATCH", body: JSON.stringify({ priority: "High" }) }),
    );
  });

  it("shows the Priority as a badge only to a Reviewer who is not the author", () => {
    renderThread("Reviewer", { userId: "someone-else" });
    expect(screen.queryByLabelText("Priority")).toBeNull();
    expect(document.querySelector("[data-priority]")?.textContent).toContain("None");
  });

  it("shows the Priority control to a Reviewer who is the author", () => {
    renderThread("Reviewer", { userId: feedback.authorId });
    expect(screen.getByLabelText("Priority")).toBeTruthy();
  });

  it("shows the Environment section and the Recreate link on the thread page only", () => {
    const { unmount } = renderThread("Reviewer");
    expect(screen.getByRole("heading", { name: "Environment" })).toBeTruthy();
    expect(screen.getByText("Environment not captured")).toBeTruthy();
    const link = screen.getByRole("link", { name: "Recreate" });
    expect(link.getAttribute("href")).toBe(`/projects/${PID}/review?recreate=${FID}`);
    unmount();
    renderThread("Reviewer", { variant: "sidebar" });
    expect(screen.queryByRole("link", { name: "Recreate" })).toBeNull();
  });
});

describe("ThreadView Edited_Marker and history controls", () => {
  const edited: FeedbackDTO = {
    ...feedback,
    contentVersion: 2,
    editedAt: "2026-01-03T00:00:00.000Z",
  };
  const editedReply: ReplyDTO = {
    ...reply,
    contentVersion: 3,
    editedAt: "2026-01-04T00:00:00.000Z",
  };

  it("shows no marker or history control at Content_Version 1", () => {
    renderThread("Owner", { userId: feedback.authorId });
    expect(screen.queryByTestId("edited-marker")).toBeNull();
    expect(screen.queryByRole("button", { name: "View history" })).toBeNull();
  });

  it("describes the marker with the time of the latest edit, for Feedback and Reply", () => {
    renderThread("Member", { feedback: edited, replies: [editedReply] });
    const markers = screen.getAllByTestId("edited-marker");
    expect(markers).toHaveLength(2);
    const described = markers.map((m) => {
      const id = m.getAttribute("aria-describedby") ?? "";
      return document.getElementById(id)?.textContent;
    });
    expect(described[0]).toBe("Edited Jan 3, 2026, 12:00 AM UTC");
    expect(described[1]).toBe("Edited Jan 4, 2026, 12:00 AM UTC");
    expect(markers[0]?.tabIndex).toBe(0);
  });

  it.each([
    ["Owner", "someone-else", true],
    ["Member", feedback.authorId, true],
    ["Member", "someone-else", false],
    ["Reviewer", "someone-else", false],
  ] as const)("history control for %s (user %s) is %s", (role, userId, shown) => {
    renderThread(role, { userId, feedback: edited, replies: [editedReply] });
    expect(screen.queryByRole("button", { name: "View history" }) !== null).toBe(shown);
    expect(screen.queryByRole("button", { name: "View Reply history" }) !== null).toBe(
      role === "Owner" || (shown && userId === reply.authorId),
    );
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
