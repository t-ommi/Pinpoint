// @vitest-environment jsdom
// Review_Workspace keyboard accessibility (Req 29.5, 29.9): every button has an accessible name,
// sidebar entries are named after their Pin, and cancelling reattach returns focus to the
// Reattach button that started it. Bridge messages are dispatched on `window` as if posted by
// the iframe.
import { STATUSES, createBridgeMessage, type FeedbackDTO } from "@pinpoint/shared";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import axe from "axe-core";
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
  status: STATUSES[0],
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

async function connectedWorkspace() {
  const view = render(
    <LiveRegionProvider>
      <ReviewWorkspace
        projectId={PID}
        projectName="Demo site"
        baseUrl={`${SITE}/`}
        allowedOrigins={[]}
        role="Owner"
        initialUrl={`${SITE}/`}
        initialThreadId={null}
      />
    </LiveRegionProvider>,
  );
  const frame = view.container.querySelector("iframe") as HTMLIFrameElement;
  vi.spyOn(frame.contentWindow as Window, "postMessage").mockImplementation(() => {});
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
  return { deliver };
}

describe("ReviewWorkspace accessibility", () => {
  it("names every button, including each sidebar entry after its Pin", async () => {
    await connectedWorkspace();
    const all = screen.getAllByRole("button");
    expect(all.length).toBeGreaterThan(0);
    expect(screen.getAllByRole("button", { name: /\S/ })).toHaveLength(all.length);
    expect(screen.getByRole("button", { name: /^Pin 1\b.*Located one/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Pin 2\b.*Lost one/ })).toBeTruthy();
  });

  it("has no scrollable-region-focusable violation with the Feedback list region present", async () => {
    await connectedWorkspace();
    const region = screen.getByRole("region", { name: "Feedback list" });
    expect(region.getAttribute("tabindex")).toBe("0");
    // axe schedules work with timers, so switch to real ones for the scan.
    vi.useRealTimers();
    const results = await axe.run(region, {
      runOnly: { type: "rule", values: ["scrollable-region-focusable"] },
    });
    expect(results.violations).toEqual([]);
  });

  it("returns focus to the Reattach button when reattach is cancelled", async () => {
    const { deliver } = await connectedWorkspace();
    const reattach = screen.getByRole("button", { name: /^Reattach/ });
    act(() => reattach.focus());
    fireEvent.click(reattach);
    deliver(createBridgeMessage("reviewMode.changed", { on: true, reattachFeedbackId: B.id }));
    const cancel = screen.getByRole("button", { name: "Cancel reattach" });
    act(() => cancel.focus());
    fireEvent.click(cancel);
    expect(screen.queryByTestId("reattach-indicator")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Reattach/ }));
  });
});
