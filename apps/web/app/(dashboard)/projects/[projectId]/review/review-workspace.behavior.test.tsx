// @vitest-environment jsdom
// Bridge and workspace tests for the Review_Workspace page (task 14.14; Req 26.2, 26.3, 26.9,
// 27.1, 27.2, 27.7). `fetch` is a stub server; Bridge messages are dispatched on `window` as if
// posted by the iframe. Every `postMessage` on the iframe window and on the workspace window is
// spied, and no call may use `*`.
import { createBridgeMessage, type BridgeMessage } from "@pinpoint/shared";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { LiveRegionProvider } from "@/components/ui-state";
import { EMBED_FALLBACK_MS } from "@/lib/review-workspace";
import { ReviewWorkspace } from "./review-workspace";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));

const PID = "11111111-1111-4111-8111-111111111111";
const SITE = "https://site.test";
const TOKEN_1 = { reviewToken: "h.first.s", expiresAt: "2026-01-01T01:00:00.000Z" };
const TOKEN_2 = { reviewToken: "h.second.s", expiresAt: "2026-01-01T02:00:00.000Z" };
const TOKEN_URL = `/api/projects/${PID}/review-token`;
const FALLBACK = /cannot be embedded/;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

let fetchMock: ReturnType<typeof vi.fn>;
/** Review-token replies, in order; the last one repeats. */
let tokenReplies: Array<() => Response>;
let hostPost: MockInstance;
beforeEach(() => {
  vi.useFakeTimers();
  tokenReplies = [() => json(TOKEN_1), () => json(TOKEN_2)];
  fetchMock = vi.fn(async (input: string) => {
    if (input.endsWith("/review-token")) {
      const next = tokenReplies.length > 1 ? tokenReplies.shift()! : tokenReplies[0]!;
      return next();
    }
    return json({ items: [] });
  });
  vi.stubGlobal("fetch", fetchMock);
  hostPost = vi.spyOn(window, "postMessage").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const flush = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));
const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const tokenFetches = () => fetchMock.mock.calls.filter(([url]) => url === TOKEN_URL).length;

function renderWorkspace() {
  const view = render(
    <LiveRegionProvider>
      <ReviewWorkspace
        projectId={PID}
        projectName="Demo site"
        baseUrl={`${SITE}/`}
        allowedOrigins={[]}
        role="Member"
        initialUrl={`${SITE}/`}
        initialThreadId={null}
      />
    </LiveRegionProvider>,
  );
  // One spy per iframe window: a remount creates a new contentWindow.
  const spies: MockInstance[] = [];
  const spyFrame = () => {
    const frame = view.container.querySelector("iframe") as HTMLIFrameElement;
    const win = frame.contentWindow as Window;
    const spy = vi.spyOn(win, "postMessage").mockImplementation(() => {});
    spies.push(spy);
    return { frame, win, spy };
  };
  let current = spyFrame();
  const deliver = (data: unknown, origin = SITE, source: unknown = current.win) =>
    act(() => {
      window.dispatchEvent(Object.assign(new Event("message"), { data, origin, source }));
    });
  /** Every postMessage call so far, across all iframe windows; none may target `*`. */
  const expectTargetsOnly = (origin: string) => {
    expect(hostPost).not.toHaveBeenCalled();
    for (const spy of spies) {
      for (const [, target] of spy.mock.calls) {
        expect(target).not.toBe("*");
        expect(target).toBe(origin);
      }
    }
  };
  return {
    ...view,
    get current() {
      return current;
    },
    respy: () => (current = spyFrame()),
    deliver,
    expectTargetsOnly,
  };
}

const sentTypes = (spy: MockInstance) => spy.mock.calls.map(([m]) => (m as BridgeMessage).type);

describe("ReviewWorkspace Bridge", () => {
  it("runs handshake.request -> token fetch -> handshake.ack, then token.request -> token.update", async () => {
    const w = renderWorkspace();
    await flush();
    expect(tokenFetches()).toBe(0);

    w.deliver(createBridgeMessage("handshake.request", { pageUrl: `${SITE}/` }));
    expect(tokenFetches()).toBe(1);
    await flush();
    expect(w.current.spy).toHaveBeenCalledExactlyOnceWith(
      createBridgeMessage("handshake.ack", TOKEN_1),
      SITE,
    );
    expect(fetchMock).toHaveBeenCalledWith(
      TOKEN_URL,
      expect.objectContaining({ method: "POST", credentials: "same-origin" }),
    );

    w.deliver(createBridgeMessage("token.request", {}));
    await flush();
    expect(tokenFetches()).toBe(2);
    expect(w.current.spy).toHaveBeenLastCalledWith(
      createBridgeMessage("token.update", TOKEN_2),
      SITE,
    );

    fireEvent.click(screen.getByRole("switch", { name: /Review mode/ }));
    expect(sentTypes(w.current.spy)).toEqual(["handshake.ack", "token.update", "reviewMode.set"]);
    w.expectTargetsOnly(SITE);
  });

  it("refuses a handshake from a disallowed iframe origin and still shows the fallback", async () => {
    const w = renderWorkspace();
    await flush();
    w.deliver(
      createBridgeMessage("handshake.request", { pageUrl: "https://evil.test/" }),
      "https://evil.test",
    );
    w.deliver(createBridgeMessage("token.request", {}), "https://evil.test");
    await flush();
    expect(tokenFetches()).toBe(0);
    expect(w.current.spy).not.toHaveBeenCalled();
    const toggle = screen.getByRole("switch", { name: /Review mode/ });
    expect(toggle.hasAttribute("disabled")).toBe(true);
    // A refused handshake does not count, so the fallback appears at 10 seconds (Req 27.1).
    await advance(EMBED_FALLBACK_MS);
    expect(screen.getByText(FALLBACK)).toBeTruthy();
    w.expectTargetsOnly(SITE);
  });

  it("shows the fallback with open-in-new-tab for the last loaded URL", async () => {
    const w = renderWorkspace();
    await flush();
    await advance(EMBED_FALLBACK_MS - 1);
    expect(screen.queryByText(FALLBACK)).toBeNull();
    await advance(1);
    expect(screen.getByText(FALLBACK)).toBeTruthy();
    const link = screen.getByRole("link", { name: "Open in new tab" });
    expect(link.getAttribute("href")).toBe(`${SITE}/`);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toContain("noopener");

    // A late handshake removes the fallback (Req 27.7), and connects the sidebar.
    w.deliver(createBridgeMessage("handshake.request", { pageUrl: `${SITE}/pricing` }));
    await flush();
    expect(screen.queryByText(FALLBACK)).toBeNull();
    expect(screen.getByTestId("current-url").textContent).toBe(`${SITE}/pricing`);
    expect(screen.getByRole("switch", { name: /Review mode/ }).hasAttribute("disabled")).toBe(
      false,
    );
    w.expectTargetsOnly(SITE);
  });

  it("resets the handshake and restarts the fallback timer when the iframe src is set again", async () => {
    // The first token fetch succeeds; the token.request refresh fails, which offers a reload.
    tokenReplies = [() => json(TOKEN_1), () => json({ error: "x" }, 500), () => json(TOKEN_2)];
    const w = renderWorkspace();
    await flush();
    w.deliver(createBridgeMessage("handshake.request", { pageUrl: `${SITE}/` }));
    await flush();
    const first = w.current;
    w.deliver(createBridgeMessage("token.request", {}));
    await flush();
    expect(sentTypes(first.spy)).toEqual(["handshake.ack"]);

    fireEvent.click(screen.getByRole("button", { name: "Reload site" }));
    await flush();
    const second = w.respy();
    expect(second.frame).not.toBe(first.frame);
    expect(screen.getByRole("switch", { name: /Review mode/ }).hasAttribute("disabled")).toBe(true);

    // The old handshake no longer counts: a token.request from the new document is ignored.
    w.deliver(createBridgeMessage("token.request", {}));
    await flush();
    expect(tokenFetches()).toBe(2);
    expect(second.spy).not.toHaveBeenCalled();

    // The new src starts a fresh 10-second fallback timer.
    await advance(EMBED_FALLBACK_MS - 1);
    expect(screen.queryByText(FALLBACK)).toBeNull();
    await advance(1);
    expect(screen.getByText(FALLBACK)).toBeTruthy();

    w.deliver(createBridgeMessage("handshake.request", { pageUrl: `${SITE}/` }));
    await flush();
    expect(screen.queryByText(FALLBACK)).toBeNull();
    expect(second.spy).toHaveBeenCalledExactlyOnceWith(
      createBridgeMessage("handshake.ack", TOKEN_2),
      SITE,
    );
    expect(sentTypes(first.spy)).toEqual(["handshake.ack"]);
    w.expectTargetsOnly(SITE);
  });
});

// Preservation tests (review-workspace-iframe-visibility, task 2.1; Req 3.2, 3.3, 3.4, 3.5).
// They describe behavior outside the bug condition and pass on the code before the layout fix.
describe("ReviewWorkspace selection and states (preserved)", () => {
  const ID_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const ID_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const feedback = (id: string, title: string) => ({
    id,
    projectId: PID,
    pageId: "33333333-3333-4333-8333-333333333333",
    canonicalUrl: `${SITE}/`,
    authorId: "44444444-4444-4444-8444-444444444444",
    authorName: "Ada",
    title,
    body: "Body",
    category: "Bug",
    status: "Open",
    anchor: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    resolvedAt: null,
  });
  const serve = (list: () => Response | Promise<Response>) =>
    fetchMock.mockImplementation(async (input: string) => {
      if (input.endsWith("/review-token")) return json(TOKEN_1);
      if (input.includes("/feedback?pageUrl=")) return list();
      return json({ items: [] });
    });

  let scrolled: MockInstance;
  beforeEach(() => {
    scrolled = vi.fn() as unknown as MockInstance;
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      writable: true,
      value: scrolled,
    });
  });
  afterEach(() => {
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  const scrolledTargets = () => scrolled.mock.contexts as Element[];

  async function connectWithTwoItems(locatedB = true) {
    serve(() => json({ items: [feedback(ID_A, "First item"), feedback(ID_B, "Second item")] }));
    const w = renderWorkspace();
    await flush();
    w.deliver(createBridgeMessage("handshake.request", { pageUrl: `${SITE}/` }));
    await flush();
    w.deliver(
      createBridgeMessage("feedback.state", {
        items: [
          { id: ID_A, pinNumber: 1, located: true },
          { id: ID_B, pinNumber: 2, located: locatedB },
        ],
      }),
    );
    await flush();
    scrolled.mockClear();
    return w;
  }

  it("selects the thread and scrolls its entry into view on pin.activated", async () => {
    const w = await connectWithTwoItems();
    w.deliver(createBridgeMessage("pin.activated", { feedbackId: ID_B }));
    await flush();
    const entry = w.container.querySelector(`li[data-feedback-id="${ID_B}"]`) as HTMLElement;
    expect(entry.getAttribute("data-selected")).toBe("true");
    expect(scrolledTargets()).toContain(entry);
    expect(scrolled).toHaveBeenCalledWith({ block: "nearest" });
  });

  it("opens an Unlocated item without a Pin activation or extra Widget message", async () => {
    const w = await connectWithTwoItems(false);
    const before = w.current.spy.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: /^Pin 2/ }));
    await flush();
    const entry = w.container.querySelector(`li[data-feedback-id="${ID_B}"]`) as HTMLElement;
    expect(entry.getAttribute("data-selected")).toBe("true");
    expect(entry.textContent).toContain("Unlocated");
    // Only the existing thread.select goes to the Widget: no extra message after it.
    const sent = w.current.spy.mock.calls.slice(before).map(([m]) => (m as BridgeMessage).type);
    expect(sent).toEqual(["thread.select"]);
    // The workspace may scroll the iframe element itself into view (the reveal applies to
    // Unlocated items too), but nothing is sent to the Widget beyond thread.select.
    for (const target of scrolledTargets()) {
      expect([w.current.frame, entry]).toContain(target);
    }
    w.expectTargetsOnly(SITE);
  });

  it("closes the open thread when it is selected again", async () => {
    const w = await connectWithTwoItems();
    const button = screen.getByRole("button", { name: /^Pin 1/ });
    fireEvent.click(button);
    await flush();
    const entry = w.container.querySelector(`li[data-feedback-id="${ID_A}"]`) as HTMLElement;
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(entry.getAttribute("data-selected")).toBe("true");
    const sentAfterOpen = w.current.spy.mock.calls.length;
    scrolled.mockClear();

    fireEvent.click(button);
    await flush();
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(entry.hasAttribute("data-selected")).toBe(false);
    expect(w.current.spy.mock.calls.length).toBe(sentAfterOpen);
    expect(scrolled).not.toHaveBeenCalled();
  });

  it("renders the empty state without a list region", async () => {
    serve(() => json({ items: [] }));
    const w = renderWorkspace();
    await flush();
    expect(screen.queryByText(/No Feedback/i) ?? screen.queryByText(/leave Feedback/)).toBeTruthy();
    expect(screen.queryByRole("region")).toBeNull();
    expect(w.container.querySelector("ol")).toBeNull();
  });

  it("renders the loading state without a list region", async () => {
    serve(() => new Promise<Response>(() => {}));
    const w = renderWorkspace();
    await flush();
    expect(screen.queryByRole("region")).toBeNull();
    expect(w.container.querySelector("ol")).toBeNull();
    expect(screen.getByText("Open count loading")).toBeTruthy();
  });

  it("renders the error state without a list region", async () => {
    serve(() => json({ error: "x" }, 500));
    const w = renderWorkspace();
    await flush();
    expect(screen.getByText(/The Feedback could not be loaded/)).toBeTruthy();
    expect(screen.queryByRole("region")).toBeNull();
    expect(w.container.querySelector("ol")).toBeNull();
  });
});
