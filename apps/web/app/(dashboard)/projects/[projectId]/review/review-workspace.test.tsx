// @vitest-environment jsdom
// Basic Review_Workspace behavior (Req 25.1, 25.2, 25.6, 27.1, 27.7). The full Bridge and
// workspace tests are in task 14.14. `fetch` is a stub server; Bridge messages are dispatched on
// `window` as if posted by the iframe.
import { createBridgeMessage } from "@pinpoint/shared";
import type { FeedbackDTO } from "@pinpoint/shared";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveRegionProvider } from "@/components/ui-state";
import { EMBED_FALLBACK_MS } from "@/lib/review-workspace";
import { ReviewWorkspace } from "./review-workspace";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));

const PID = "11111111-1111-4111-8111-111111111111";
const SITE = "https://site.test";
const TOKEN = { reviewToken: "header.payload.signature", expiresAt: "2026-01-01T01:00:00.000Z" };

const item = (id: string, status: FeedbackDTO["status"], createdAt: string): FeedbackDTO => ({
  id,
  projectId: PID,
  pageId: "33333333-3333-4333-8333-333333333333",
  canonicalUrl: `${SITE}/`,
  authorId: "44444444-4444-4444-8444-444444444444",
  authorName: "Ada",
  title: `Feedback ${id.slice(0, 1)}`,
  body: "Body",
  category: "Bug",
  status,
  anchor: null,
  createdAt,
  resolvedAt: null,
  priority: "None",
  environment: null,
  pinNumber: 1,
  contentVersion: 1,
  editedAt: null,
});
const A = item("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "Open", "2026-01-01T00:00:00.000Z");
const B = item("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "Resolved", "2026-01-02T00:00:00.000Z");

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.useFakeTimers();
  fetchMock = vi.fn(async (input: string) => {
    if (input.endsWith("/review-token")) return json(TOKEN);
    if (input.includes("/feedback?pageUrl=")) return json({ items: [B, A] });
    return json({ items: [] });
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const flush = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));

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
  const frame = view.container.querySelector("iframe") as HTMLIFrameElement;
  const posted = vi
    .spyOn(frame.contentWindow as Window, "postMessage")
    .mockImplementation(() => {});
  const deliver = (data: unknown) =>
    act(() => {
      window.dispatchEvent(
        Object.assign(new Event("message"), { data, origin: SITE, source: frame.contentWindow }),
      );
    });
  return { ...view, frame, posted, deliver };
}

describe("ReviewWorkspace", () => {
  it("shows the toolbar, the Base_URL iframe and the Page's Feedback with Pin numbers", async () => {
    const { frame } = renderWorkspace();
    await flush();
    expect(screen.getByRole("heading", { name: "Demo site" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to project" }).getAttribute("href")).toBe(
      `/projects/${PID}`,
    );
    expect(screen.getByTestId("current-url").textContent).toBe(`${SITE}/`);
    expect(frame.getAttribute("src")).toBe(`${SITE}/`);
    const toggle = screen.getByRole("switch", { name: /Review mode/ });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText("1 open")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/projects/${PID}/feedback?pageUrl=${encodeURIComponent(`${SITE}/`)}`,
      expect.anything(),
    );
    const pins = screen.getAllByLabelText(/^Pin \d+$/).map((el) => el.textContent);
    expect(pins).toEqual(["1", "2"]);

    fireEvent.click(screen.getByRole("button", { name: /Tablet 768px/ }));
    expect(frame.style.width).toBe("768px");
  });

  // review-workspace-iframe-visibility, task 4.1 (Req 2.1, 2.2, 2.4).
  it("keeps the iframe column sticky at the large breakpoint", async () => {
    const { frame } = renderWorkspace();
    await flush();
    // The iframe sits in the Recreate_Mode frame box (feedback-improvements Req 4); the sticky
    // column is the box's parent.
    const wrapper = screen.getByTestId("frame-box").parentElement as HTMLElement;
    expect(wrapper.contains(frame)).toBe(true);
    expect(wrapper.classList.contains("lg:sticky")).toBe(true);
    expect(wrapper.classList.contains("lg:self-start")).toBe(true);
  });

  it("puts the Feedback list in a named, focusable, scrollable region", async () => {
    renderWorkspace();
    await flush();
    const region = screen.getByRole("region", { name: "Feedback list" });
    expect(region.getAttribute("tabindex")).toBe("0");
    expect(region.classList.contains("overflow-y-auto")).toBe(true);
  });

  it("scrolls the iframe into view on selection, and not when the selection is cleared", async () => {
    const { frame } = renderWorkspace();
    const scroll = vi.fn();
    frame.scrollIntoView = scroll;
    await flush();
    const button = screen.getByRole("button", { name: /^Pin 1/ });
    fireEvent.click(button);
    await flush();
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll).toHaveBeenCalledWith({ block: "nearest" });

    scroll.mockClear();
    fireEvent.click(button);
    await flush();
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(scroll).not.toHaveBeenCalled();
  });

  it("shows the embed fallback after 10 seconds and removes it on a late handshake", async () => {
    const { deliver, posted } = renderWorkspace();
    await flush();
    await act(async () => void (await vi.advanceTimersByTimeAsync(EMBED_FALLBACK_MS - 1)));
    expect(screen.queryByText(/cannot be embedded/)).toBeNull();
    await act(async () => void (await vi.advanceTimersByTimeAsync(1)));
    expect(screen.getByText(/cannot be embedded/)).toBeTruthy();
    const link = screen.getByRole("link", { name: "Open in new tab" });
    expect(link.getAttribute("href")).toBe(`${SITE}/`);
    expect(link.getAttribute("target")).toBe("_blank");

    deliver(createBridgeMessage("handshake.request", { pageUrl: `${SITE}/` }));
    await flush();
    expect(screen.queryByText(/cannot be embedded/)).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/projects/${PID}/review-token`,
      expect.objectContaining({ method: "POST" }),
    );
    expect(posted).toHaveBeenCalledWith(createBridgeMessage("handshake.ack", TOKEN), SITE);
    const toggle = screen.getByRole("switch", { name: /Review mode/ });
    expect(toggle.hasAttribute("disabled")).toBe(false);
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(posted).toHaveBeenLastCalledWith(
      createBridgeMessage("reviewMode.set", { on: true }),
      SITE,
    );

    deliver(
      createBridgeMessage("feedback.state", {
        items: [
          { id: A.id, pinNumber: 1, located: false },
          { id: B.id, pinNumber: 2, located: true },
        ],
      }),
    );
    expect(screen.getAllByText("Unlocated")).toHaveLength(1);
  });
});
