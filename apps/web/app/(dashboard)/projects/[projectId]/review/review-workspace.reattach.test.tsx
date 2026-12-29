// @vitest-environment jsdom
// Reattach controls in the Review_Workspace sidebar (Req 28.3, 28.6, 28.7). Fuller reattach
// coverage is task 14.17. `fetch` is a stub server; Bridge messages are dispatched on `window`
// as if posted by the iframe.
import { createBridgeMessage, type FeedbackDTO, type Role } from "@pinpoint/shared";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveRegionProvider } from "@/components/ui-state";
import { ReviewWorkspace } from "./review-workspace";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));

const PID = "11111111-1111-4111-8111-111111111111";
const SITE = "https://site.test";
const TOKEN = { reviewToken: "header.payload.signature", expiresAt: "2026-01-01T01:00:00.000Z" };

const item = (id: string, title: string, createdAt: string): FeedbackDTO => ({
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
  createdAt,
  resolvedAt: null,
  priority: "None",
  environment: null,
  pinNumber: 1,
  contentVersion: 1,
  editedAt: null,
});
const A = item("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "Located one", "2026-01-01T00:00:00.000Z");
const B = item("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "Lost one", "2026-01-02T00:00:00.000Z");

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      if (input.endsWith("/review-token")) return json(TOKEN);
      if (input.includes("/feedback?pageUrl=")) return json({ items: [A, B] });
      return json({ items: [] });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const flush = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));

async function connectedWorkspace(role: Role) {
  const view = render(
    <LiveRegionProvider>
      <ReviewWorkspace
        projectId={PID}
        projectName="Demo site"
        baseUrl={`${SITE}/`}
        allowedOrigins={[]}
        role={role}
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
  await flush();
  deliver(createBridgeMessage("handshake.request", { pageUrl: `${SITE}/` }));
  await flush();
  deliver(
    createBridgeMessage("feedback.state", {
      items: [
        { id: A.id, pinNumber: 1, located: true },
        { id: B.id, pinNumber: 2, located: false },
      ],
    }),
  );
  return { posted, deliver };
}

describe("ReviewWorkspace reattach", () => {
  it("offers Reattach only on Unlocated entries and sends reattach.start", async () => {
    const { posted, deliver } = await connectedWorkspace("Reviewer");
    const buttons = screen.getAllByRole("button", { name: /^Reattach/ });
    expect(buttons).toHaveLength(1);
    expect(buttons[0]!.getAttribute("aria-label")).toContain("Lost one");
    fireEvent.click(buttons[0]!);
    expect(posted).toHaveBeenLastCalledWith(
      createBridgeMessage("reattach.start", { feedbackId: B.id }),
      SITE,
    );

    // The Widget confirms reattach mode; the sidebar shows which Feedback is being reattached.
    deliver(createBridgeMessage("reviewMode.changed", { on: true, reattachFeedbackId: B.id }));
    expect(screen.getByTestId("reattach-indicator").textContent).toContain("Lost one");
    expect(screen.getByRole("switch", { name: /Review mode/ }).getAttribute("aria-checked")).toBe(
      "true",
    );

    // Cancel turns Review_Mode off without a reattach request (Req 28.6).
    fireEvent.click(screen.getByRole("button", { name: "Cancel reattach" }));
    expect(screen.queryByTestId("reattach-indicator")).toBeNull();
    expect(posted).toHaveBeenLastCalledWith(
      createBridgeMessage("reviewMode.set", { on: false }),
      SITE,
    );
  });

  it("removes the indicator and the badge once the Widget reports the reattach", async () => {
    const { deliver } = await connectedWorkspace("Owner");
    deliver(createBridgeMessage("reviewMode.changed", { on: true, reattachFeedbackId: B.id }));
    expect(screen.getByTestId("reattach-indicator")).toBeTruthy();
    deliver(createBridgeMessage("reviewMode.changed", { on: false }));
    deliver(createBridgeMessage("feedback.reattached", { feedbackId: B.id }));
    deliver(
      createBridgeMessage("feedback.state", {
        items: [
          { id: A.id, pinNumber: 1, located: true },
          { id: B.id, pinNumber: 2, located: true },
        ],
      }),
    );
    await flush();
    expect(screen.queryByTestId("reattach-indicator")).toBeNull();
    expect(screen.queryByText("Unlocated")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Reattach/ })).toBeNull();
  });
});
