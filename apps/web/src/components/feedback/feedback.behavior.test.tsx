// @vitest-environment jsdom
// Dashboard thread view and feedback list behavior (Req 6.14, 19.5, 19.7, 20.6, 21.6, 29.1 to
// 29.3, 29.8, 29.10). Complements thread-view.test.tsx. `fetch` is a stub server per test.
import { ROLES, STATUSES, can } from "@pinpoint/shared";
import type { FeedbackDTO, ReplyDTO, Role } from "@pinpoint/shared";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LiveRegionProvider, REQUEST_ERROR_MESSAGES } from "@/components/ui-state";

import { FeedbackBrowser } from "./feedback-browser";
import { ThreadView } from "./thread-view";
import { THREAD_POLL_INTERVAL_MS } from "./use-visible-polling";

const PID = "11111111-1111-4111-8111-111111111111";
const FID = "22222222-2222-4222-8222-222222222222";
const PATHNAME = `/projects/${PID}/feedback`;

const router = { replace: vi.fn(), push: vi.fn(), refresh: vi.fn() };
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => PATHNAME,
}));

const feedback: FeedbackDTO = {
  id: FID,
  projectId: PID,
  pageId: "33333333-3333-4333-8333-333333333333",
  canonicalUrl: "https://site.test/pricing",
  authorId: "44444444-4444-4444-8444-444444444444",
  authorName: "Ada",
  title: "Button is cut off",
  body: "The pricing button is clipped.",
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
  body: "First reply",
  createdAt: "2026-01-02T00:00:00.000Z",
  contentVersion: 1,
  editedAt: null,
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const serverError = () => json(500, { error: { code: "internal", message: "x" } });

/** The polite live region rendered by LiveRegionProvider. */
const liveRegion = () =>
  screen.getAllByRole("status").find((el) => el.getAttribute("aria-live") === "polite");

const setVisibility = (state: DocumentVisibilityState) => {
  Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
  document.dispatchEvent(new Event("visibilitychange"));
};

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  setVisibility("visible");
  router.replace.mockClear();
  router.push.mockClear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function renderThread(
  role: Role,
  initialReplies: readonly ReplyDTO[] = [reply],
  userId?: string,
  initialFeedback: FeedbackDTO = feedback,
) {
  return render(
    <LiveRegionProvider>
      <ThreadView
        projectId={PID}
        role={role}
        userId={userId}
        initialFeedback={initialFeedback}
        initialReplies={initialReplies}
      />
    </LiveRegionProvider>,
  );
}

describe("ThreadView Role-based controls", () => {
  it.each(ROLES)("shows the Status control and Reply composer as can() permits for %s", (role) => {
    renderThread(role);
    expect(screen.queryByLabelText("Status") !== null).toBe(can(role, "feedback.status"));
    expect(screen.queryByLabelText("Reply") !== null).toBe(can(role, "reply.create"));
    if (!can(role, "feedback.status")) expect(screen.getByText(feedback.status)).toBeTruthy();
  });
});

describe("ThreadView outcomes", () => {
  it("shows and announces a saved Status change", async () => {
    const next = STATUSES[2];
    fetchMock.mockResolvedValue(json(200, { ...feedback, status: next, resolvedAt: "x" }));
    renderThread("Member");
    const select = screen.getByLabelText("Status") as HTMLSelectElement;
    select.focus();
    fireEvent.change(select, { target: { value: next } });
    await waitFor(() => expect(liveRegion()?.textContent).toBe(`Status changed to ${next}.`));
    expect(select.value).toBe(next);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.activeElement).toBe(select);
  });

  it("announces a posted Reply and shows it last after the refetch", async () => {
    const created: ReplyDTO = { ...reply, id: "66666666-6666-4666-8666-666666666666", body: "Ok" };
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") return json(201, created);
      if (url.endsWith("/replies")) return json(200, { items: [reply, created] });
      return json(200, feedback);
    });
    renderThread("Reviewer");
    fireEvent.change(screen.getByLabelText("Reply"), { target: { value: "Ok" } });
    fireEvent.click(screen.getByRole("button", { name: "Post reply" }));
    await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(2));
    expect(screen.getAllByRole("listitem").at(-1)?.textContent).toContain("Ok");
    expect(liveRegion()?.textContent).toBe("Reply posted.");
  });

  it("treats a non-201 success response as a failed Reply", async () => {
    fetchMock.mockResolvedValue(json(200, reply));
    renderThread("Owner");
    const input = screen.getByLabelText("Reply") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "Kept" } });
    fireEvent.click(screen.getByRole("button", { name: "Post reply" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/not saved/));
    expect(input.value).toBe("Kept");
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
  });

  it("keeps the text and shows the error when the network fails", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    renderThread("Member");
    const input = screen.getByLabelText("Reply") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "Offline" } });
    fireEvent.click(screen.getByRole("button", { name: "Post reply" }));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain(REQUEST_ERROR_MESSAGES.network),
    );
    expect(input.value).toBe("Offline");
  });
});

describe("ThreadView polling", () => {
  const pollResponses = (status: FeedbackDTO["status"], replies: readonly ReplyDTO[]) =>
    fetchMock.mockImplementation(async (url: string) =>
      url.endsWith("/replies") ? json(200, { items: replies }) : json(200, { ...feedback, status }),
    );

  it("refetches only while the tab is visible and shows new Replies and Status", async () => {
    vi.useFakeTimers();
    const newer: ReplyDTO = { ...reply, id: "77777777-7777-4777-8777-777777777777", body: "New" };
    pollResponses(STATUSES[2], [reply, newer]);
    renderThread("Reviewer");

    act(() => setVisibility("hidden"));
    await act(async () => void (await vi.advanceTimersByTimeAsync(THREAD_POLL_INTERVAL_MS * 2)));
    expect(fetchMock).not.toHaveBeenCalled();

    act(() => setVisibility("visible"));
    await act(async () => void (await vi.advanceTimersByTimeAsync(THREAD_POLL_INTERVAL_MS)));
    expect(fetchMock).toHaveBeenCalledTimes(2); // Feedback and Replies
    expect(screen.getByText("New")).toBeTruthy();
    expect(screen.getByText(STATUSES[2])).toBeTruthy();
  });

  it("shows a refresh error with a retry that re-sends the requests", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValue(serverError());
    renderThread("Reviewer");
    await act(async () => void (await vi.advanceTimersByTimeAsync(THREAD_POLL_INTERVAL_MS)));
    expect(screen.getByRole("alert").textContent).toMatch(/could not be refreshed/);
    vi.useRealTimers();

    pollResponses(feedback.status, [reply]);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});

describe("FeedbackBrowser states", () => {
  const second: FeedbackDTO = {
    ...feedback,
    id: "88888888-8888-4888-8888-888888888888",
    title: "Second item",
  };
  const renderBrowser = (props: Partial<Parameters<typeof FeedbackBrowser>[0]> = {}) =>
    render(
      <FeedbackBrowser
        projectId={PID}
        role="Reviewer"
        filters={{}}
        initial={{ items: [] }}
        authors={[]}
        pages={[]}
        {...props}
      />,
    );

  it.each(ROLES)("shows the empty state with the review workspace action for %s", (role) => {
    renderBrowser({ role });
    expect(screen.getByText("No Feedback yet")).toBeTruthy();
    const link = screen.queryByRole("link", { name: "Open review workspace" });
    expect(link !== null).toBe(can(role, "feedback.create"));
    expect(link?.getAttribute("href")).toBe(`/projects/${PID}/review`);
  });

  it("shows the filtered-empty state whose control clears every filter", () => {
    renderBrowser({ filters: { status: "Open", category: "Bug" } });
    expect(screen.getByText("No Feedback matches the active filters.")).toBeTruthy();
    expect(screen.queryByText("No Feedback yet")).toBeNull();
    const clear = screen.getAllByRole("button", { name: "Clear filters" }).at(-1);
    fireEvent.click(clear as HTMLElement);
    expect(router.replace).toHaveBeenCalledWith(PATHNAME, { scroll: false });
  });

  it("writes a changed filter to the query string", () => {
    renderBrowser({ initial: { items: [feedback] } });
    fireEvent.change(screen.getByLabelText("Category"), { target: { value: "Design" } });
    expect(router.replace).toHaveBeenCalledWith(`${PATHNAME}?category=Design`, { scroll: false });
  });

  it("loads more with a loading indicator, then an error with retry for the same cursor", async () => {
    let release: (res: Response) => void = () => {};
    fetchMock.mockImplementationOnce(() => new Promise<Response>((r) => (release = r)));
    renderBrowser({ initial: { items: [feedback], nextCursor: "c1" } });

    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(screen.getByRole("status", { name: "Loading more Feedback…" })).toBeTruthy();
    await act(async () => release(serverError()));
    expect(screen.queryByRole("status", { name: "Loading more Feedback…" })).toBeNull();
    expect(screen.getByRole("alert").textContent).toBe(REQUEST_ERROR_MESSAGES.server);
    expect(screen.getByText(feedback.title)).toBeTruthy();

    fetchMock.mockResolvedValueOnce(json(200, { items: [second] }));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getByText(second.title)).toBeTruthy());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    const urls = fetchMock.mock.calls.map((call) => new URL(String(call[0]), "https://x.test"));
    expect(urls.map((u) => u.searchParams.get("cursor"))).toEqual(["c1", "c1"]);
  });
});

describe("ThreadView Feedback editing", () => {
  const AUTHOR = feedback.authorId;
  const url = `/api/projects/${PID}/feedback/${FID}`;
  const openEdit = () => fireEvent.click(screen.getByRole("button", { name: "Edit" }));

  it("offers Edit only to the author, even for an Owner", () => {
    renderThread("Owner", [reply], "someone-else");
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    cleanup();
    renderThread("Reviewer", [reply], AUTHOR);
    expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
  });

  it("prefills and focuses the form, and Escape closes it and refocuses Edit", () => {
    renderThread("Member", [reply], AUTHOR);
    openEdit();
    const text = screen.getByLabelText("Feedback text") as HTMLTextAreaElement;
    expect(text.value).toBe(`${feedback.title}\n\n${feedback.body}`);
    expect(document.activeElement).toBe(text);
    fireEvent.keyDown(text, { key: "Escape" });
    expect(screen.queryByLabelText("Feedback text")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Edit" }));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows a validation message and no dialog for empty text", () => {
    renderThread("Member", [reply], AUTHOR);
    openEdit();
    fireEvent.change(screen.getByLabelText("Feedback text"), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByRole("alert").textContent).toMatch(/Enter text/);
    expect(screen.queryByRole("button", { name: "Save change" })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("cancelling the confirmation sends nothing and keeps the entered text", () => {
    renderThread("Member", [reply], AUTHOR);
    openEdit();
    fireEvent.change(screen.getByLabelText("Feedback text"), { target: { value: "New title" } });
    const save = screen.getByRole("button", { name: "Save" });
    fireEvent.click(save);
    expect(screen.getByRole("button", { name: "Save change" })).toBeTruthy();
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }));
    expect(fetchMock).not.toHaveBeenCalled();
    expect((screen.getByLabelText("Feedback text") as HTMLTextAreaElement).value).toBe("New title");
  });

  it("sends the split text and version, then shows the marker and announces", async () => {
    const saved: FeedbackDTO = {
      ...feedback,
      title: "New title",
      body: "More",
      category: "Design",
      contentVersion: 2,
      editedAt: "2026-01-03T00:00:00.000Z",
    };
    fetchMock.mockResolvedValue(json(200, saved));
    renderThread("Member", [reply], AUTHOR);
    openEdit();
    fireEvent.change(screen.getByLabelText("Feedback text"), {
      target: { value: "New title\n\nMore" },
    });
    fireEvent.change(screen.getByLabelText("Edit category"), { target: { value: "Design" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.click(screen.getByRole("button", { name: "Save change" }));
    await waitFor(() => expect(liveRegion()?.textContent).toBe("Change saved."));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      url,
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({
          title: "New title",
          body: "More",
          category: "Design",
          expectedVersion: 1,
        }),
      }),
    );
    expect(screen.queryByLabelText("Feedback text")).toBeNull();
    expect(screen.getByText("More")).toBeTruthy();
    expect(screen.getByTestId("edited-marker")).toBeTruthy();
  });

  it("shows the changed-elsewhere state on 409 with the latest content and kept text", async () => {
    const latest: FeedbackDTO = {
      ...feedback,
      title: "Someone else's title",
      body: "Their body",
      contentVersion: 2,
      editedAt: "2026-01-03T00:00:00.000Z",
    };
    fetchMock.mockResolvedValue(
      json(409, { error: { code: "version_conflict", message: "x" }, current: latest }),
    );
    renderThread("Member", [reply], AUTHOR);
    openEdit();
    fireEvent.change(screen.getByLabelText("Feedback text"), { target: { value: "Mine" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.click(screen.getByRole("button", { name: "Save change" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/changed elsewhere/));
    expect((screen.getByLabelText("Feedback text") as HTMLTextAreaElement).value).toBe("Mine");
    const aside = screen.getByLabelText("Latest saved content");
    expect(aside.textContent).toContain("Someone else's title");
    expect(aside.textContent).toContain("Their body");
  });

  it("keeps the form and shows an error for any other failure", async () => {
    fetchMock.mockResolvedValue(serverError());
    renderThread("Member", [reply], AUTHOR);
    openEdit();
    fireEvent.change(screen.getByLabelText("Feedback text"), { target: { value: "Mine" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.click(screen.getByRole("button", { name: "Save change" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/not saved/));
    expect((screen.getByLabelText("Feedback text") as HTMLTextAreaElement).value).toBe("Mine");
  });
});

describe("ThreadView Reply editing", () => {
  const replyUrl = `/api/projects/${PID}/feedback/${FID}/replies/${reply.id}`;

  it("edits a Reply with confirmation and sends the version", async () => {
    const saved: ReplyDTO = {
      ...reply,
      body: "Changed",
      contentVersion: 2,
      editedAt: "2026-01-03T00:00:00.000Z",
    };
    fetchMock.mockResolvedValue(json(200, saved));
    renderThread("Reviewer", [reply], reply.authorId);
    fireEvent.click(screen.getByRole("button", { name: "Edit Reply" }));
    const text = screen.getByLabelText("Reply text") as HTMLTextAreaElement;
    expect(text.value).toBe(reply.body);
    expect(document.activeElement).toBe(text);
    fireEvent.change(text, { target: { value: "Changed" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Reply" }));
    fireEvent.click(screen.getByRole("button", { name: "Save change" }));
    await waitFor(() => expect(screen.getByText("Changed")).toBeTruthy());
    expect(fetchMock).toHaveBeenCalledWith(
      replyUrl,
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ body: "Changed", expectedVersion: 1 }),
      }),
    );
    expect(screen.getByTestId("edited-marker")).toBeTruthy();
    expect(liveRegion()?.textContent).toBe("Change saved.");
  });

  it("shows the changed-elsewhere state on 409", async () => {
    const latest: ReplyDTO = { ...reply, body: "Their reply", contentVersion: 2 };
    fetchMock.mockResolvedValue(
      json(409, { error: { code: "version_conflict", message: "x" }, current: latest }),
    );
    renderThread("Reviewer", [reply], reply.authorId);
    fireEvent.click(screen.getByRole("button", { name: "Edit Reply" }));
    fireEvent.change(screen.getByLabelText("Reply text"), { target: { value: "Mine" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Reply" }));
    fireEvent.click(screen.getByRole("button", { name: "Save change" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/changed elsewhere/));
    expect((screen.getByLabelText("Reply text") as HTMLTextAreaElement).value).toBe("Mine");
    expect(screen.getByLabelText("Latest saved Reply").textContent).toContain("Their reply");
  });
});

describe("ThreadView deletion", () => {
  const url = `/api/projects/${PID}/feedback/${FID}`;

  it("offers Delete to the author and to an Owner, not to another Member", () => {
    renderThread("Member", [reply], "someone-else");
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    cleanup();
    renderThread("Owner", [reply], "someone-else");
    expect(screen.getByRole("button", { name: "Delete" })).toBeTruthy();
  });

  it("names the Feedback in the dialog, sends nothing on cancel and refocuses Delete", () => {
    renderThread("Owner", [reply], "someone-else");
    const del = screen.getByRole("button", { name: "Delete" });
    fireEvent.click(del);
    expect(screen.getByRole("heading", { name: "Delete this Feedback?" })).toBeTruthy();
    expect(screen.getAllByText(feedback.title).length).toBeGreaterThan(1);
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(del);
  });

  it("deletes once, announces and goes to the feedback list from the thread page", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    const onChange = vi.fn();
    render(
      <LiveRegionProvider>
        <ThreadView
          projectId={PID}
          role="Owner"
          userId="x"
          initialFeedback={feedback}
          initialReplies={[reply]}
          onChange={onChange}
        />
      </LiveRegionProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    const confirm = screen.getByRole("button", { name: "Delete Feedback" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await waitFor(() => expect(router.push).toHaveBeenCalledWith(`/projects/${PID}/feedback`));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(url, expect.objectContaining({ method: "DELETE" }));
    expect(liveRegion()?.textContent).toBe("Feedback deleted.");
    expect(onChange).toHaveBeenCalled();
  });

  it("stays on the thread without navigating in the sidebar and shows a deleted note", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    render(
      <LiveRegionProvider>
        <ThreadView
          projectId={PID}
          role="Owner"
          initialFeedback={feedback}
          initialReplies={[]}
          variant="sidebar"
        />
      </LiveRegionProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete Feedback" }));
    await waitFor(() => expect(screen.getByText("This Feedback was deleted.")).toBeTruthy());
    expect(router.push).not.toHaveBeenCalled();
  });

  it("keeps the Feedback and shows an error when deletion fails", async () => {
    fetchMock.mockResolvedValue(serverError());
    renderThread("Owner", [reply], "someone-else");
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete Feedback" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/not deleted/));
    expect(screen.getByText(feedback.body)).toBeTruthy();
    expect(router.push).not.toHaveBeenCalled();
  });

  it("deletes a Reply after confirmation and removes it from the thread", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    renderThread("Owner", [reply], "someone-else");
    fireEvent.click(screen.getByRole("button", { name: "Delete Reply" }));
    const dialog = screen.getByRole("dialog", { name: "Delete this Reply?" });
    expect(within(dialog).getByText(reply.body)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete Reply" }));
    await waitFor(() => expect(screen.getByText("No Replies yet.")).toBeTruthy());
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/projects/${PID}/feedback/${FID}/replies/${reply.id}`,
      expect.objectContaining({ method: "DELETE" }),
    );
    expect(liveRegion()?.textContent).toBe("Reply deleted.");
  });

  it("keeps the Reply and shows an error when its deletion fails", async () => {
    fetchMock.mockResolvedValue(serverError());
    renderThread("Owner", [reply], "someone-else");
    fireEvent.click(screen.getByRole("button", { name: "Delete Reply" }));
    const dialog = screen.getByRole("dialog", { name: "Delete this Reply?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete Reply" }));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toMatch(/Reply was not deleted/),
    );
    expect(screen.getByText(reply.body)).toBeTruthy();
  });
});

describe("ThreadView history", () => {
  it("opens the History_Viewer for an edited Feedback", async () => {
    const edited: FeedbackDTO = {
      ...feedback,
      contentVersion: 2,
      editedAt: "2026-01-03T00:00:00.000Z",
    };
    fetchMock.mockResolvedValue(
      json(200, {
        items: [
          {
            version: 1,
            title: "Old",
            body: "Old body",
            category: "Bug",
            editorName: "Ada",
            savedAt: "2026-01-01T00:00:00.000Z",
          },
          {
            version: 2,
            title: "New",
            body: "New body",
            category: "Bug",
            editorName: "Ada",
            savedAt: "2026-01-03T00:00:00.000Z",
          },
        ],
      }),
    );
    renderThread("Owner", [], "someone-else", edited);
    fireEvent.click(screen.getByRole("button", { name: "View history" }));
    await waitFor(() => expect(screen.getByText("Old body")).toBeTruthy());
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/projects/${PID}/feedback/${FID}/history`,
      expect.anything(),
    );
    expect(screen.getByText("Current")).toBeTruthy();
    expect(screen.getByText("Original")).toBeTruthy();
  });
});
