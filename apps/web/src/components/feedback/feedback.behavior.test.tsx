// @vitest-environment jsdom
// Dashboard thread view and feedback list behavior (Req 6.14, 19.5, 19.7, 20.6, 21.6, 29.1 to
// 29.3, 29.8, 29.10). Complements thread-view.test.tsx. `fetch` is a stub server per test.
import { ROLES, STATUSES, can } from "@pinpoint/shared";
import type { FeedbackDTO, ReplyDTO, Role } from "@pinpoint/shared";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function renderThread(role: Role, initialReplies: readonly ReplyDTO[] = [reply]) {
  return render(
    <LiveRegionProvider>
      <ThreadView
        projectId={PID}
        role={role}
        initialFeedback={feedback}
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
