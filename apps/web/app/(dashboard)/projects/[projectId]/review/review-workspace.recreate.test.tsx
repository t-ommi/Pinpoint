// @vitest-environment jsdom
// Recreate_Mode in the Review_Workspace (Req 4.3 to 4.15): entry from the `recreate` URL
// parameter and from the sidebar, exit and presets, the not-found state, the
// Environment_Mismatch_Notice and the embed fallback. `fetch` is a stub server and Bridge messages
// are dispatched on `window` as if the iframe had posted them.
import { createBridgeMessage, type BridgeMessage, type FeedbackDTO } from "@pinpoint/shared";
import type { EnvironmentSnapshot } from "@pinpoint/shared";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveRegionProvider } from "@/components/ui-state";
import { EMBED_FALLBACK_MS, readCurrentEnvironment } from "@/lib/review-workspace";
import { ReviewWorkspace } from "./review-workspace";

const replace = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));

const PID = "11111111-1111-4111-8111-111111111111";
const SITE = "https://site.test";
const PAGE = `${SITE}/pricing`;
const FID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TOKEN = { reviewToken: "h.p.s", expiresAt: "2026-01-01T01:00:00.000Z" };
const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const env = (overrides: Partial<EnvironmentSnapshot> = {}): EnvironmentSnapshot => ({
  version: 1,
  browserName: "Chrome",
  browserVersion: "120.0.0.0",
  osName: "Windows",
  osVersion: "10",
  userAgent: CHROME_UA,
  viewportWidth: 1024,
  viewportHeight: 768,
  screenWidth: 1920,
  screenHeight: 1080,
  devicePixelRatio: 1,
  scrollX: 0,
  scrollY: 640,
  language: "en-US",
  timeZone: "UTC",
  colorScheme: "light",
  touchSupport: false,
  ...overrides,
});

const feedback = (environment: unknown): FeedbackDTO => ({
  id: FID,
  projectId: PID,
  pageId: "33333333-3333-4333-8333-333333333333",
  canonicalUrl: PAGE,
  authorId: "44444444-4444-4444-8444-444444444444",
  authorName: "Ada",
  title: "Broken header",
  body: "Body",
  category: "Bug",
  status: "Open",
  priority: "None",
  anchor: null,
  environment,
  pinNumber: 1,
  contentVersion: 1,
  editedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  resolvedAt: null,
});

let detail: () => Response;
let listItems: FeedbackDTO[];
let clientWidth = 0;

beforeEach(() => {
  vi.useFakeTimers();
  replace.mockClear();
  listItems = [];
  detail = () => json({ error: "not found" }, 404);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      if (input.endsWith("/review-token")) return json(TOKEN);
      if (input.includes("/feedback?pageUrl=")) return json({ items: listItems });
      if (input.endsWith(`/feedback/${FID}`)) return detail();
      return json({ items: [] });
    }),
  );
  vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(CHROME_UA);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => clientWidth);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  clientWidth = 0;
});

const flush = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));

function renderWorkspace(initialRecreate: string | null, initialUrl = `${SITE}/`) {
  const view = render(
    <LiveRegionProvider>
      <ReviewWorkspace
        projectId={PID}
        projectName="Demo site"
        baseUrl={`${SITE}/`}
        allowedOrigins={[]}
        role="Member"
        initialUrl={initialUrl}
        initialThreadId={null}
        initialRecreate={initialRecreate}
      />
    </LiveRegionProvider>,
  );
  const frame = () => view.container.querySelector("iframe") as HTMLIFrameElement;
  const spyFrame = () =>
    vi.spyOn(frame().contentWindow as Window, "postMessage").mockImplementation(() => {});
  let posted = spyFrame();
  const handshake = async (pageUrl: string) => {
    // The iframe may have been remounted for the Feedback's Page.
    posted = spyFrame();
    act(() => {
      window.dispatchEvent(
        Object.assign(new Event("message"), {
          data: createBridgeMessage("handshake.request", { pageUrl }),
          origin: SITE,
          source: frame().contentWindow,
        }),
      );
    });
    await flush();
  };
  const sent = () =>
    posted.mock.calls.map(([m]) => m as BridgeMessage).filter((m) => m.type !== "handshake.ack");
  return { ...view, frame, handshake, sent };
}

describe("Recreate_Mode entry from the URL", () => {
  it("loads the Feedback Page at the captured size and scrolls after the handshake", async () => {
    detail = () => json(feedback(env()));
    const w = renderWorkspace(FID);
    // No iframe src while the Feedback loads, so the Base_URL is never loaded first.
    expect(w.frame().getAttribute("src")).toBeNull();
    await flush();
    expect(w.frame().getAttribute("src")).toBe(PAGE);
    expect(w.frame().style.width).toBe("1024px");
    expect(w.frame().style.height).toBe("768px");
    expect(screen.getByTestId("recreate-size").textContent).toBe("Recreating at 1024 × 768");
    expect(screen.getByTestId("recreate-scale").textContent).toBe("Scale 100%");
    expect(replace).not.toHaveBeenCalled();
    await w.handshake(PAGE);
    expect(w.sent()).toEqual([
      createBridgeMessage("scroll.to", { feedbackId: FID, scrollX: 0, scrollY: 640 }),
    ]);
  });

  it("scales the iframe down to fit and shows the whole percentage", async () => {
    clientWidth = 512;
    detail = () => json(feedback(env()));
    const w = renderWorkspace(FID);
    await flush();
    // 512 / 1024 = 0.5 is smaller than the height ratio (about 0.7 of the window height).
    expect(w.frame().style.transform).toBe("scale(0.5)");
    expect(w.frame().style.width).toBe("1024px");
    expect(screen.getByTestId("recreate-scale").textContent).toBe("Scale 50%");
    expect((screen.getByTestId("frame-box") as HTMLElement).style.width).toBe("512px");
  });

  it("selects the thread instead of scrolling when no scroll position was captured", async () => {
    detail = () => json(feedback(env({ scrollX: null })));
    const w = renderWorkspace(FID);
    await flush();
    await w.handshake(PAGE);
    // thread.select follows the Widget's first Feedback state report.
    act(() => {
      window.dispatchEvent(
        Object.assign(new Event("message"), {
          data: createBridgeMessage("feedback.state", { items: [] }),
          origin: SITE,
          source: w.frame().contentWindow,
        }),
      );
    });
    expect(w.sent()).toEqual([createBridgeMessage("thread.select", { feedbackId: FID })]);
  });
});

describe("Recreate_Mode entry from the sidebar", () => {
  it("enters Recreate_Mode without reloading, sets the parameter and scrolls", async () => {
    listItems = [feedback(env({ viewportWidth: 800, viewportHeight: 600 }))];
    // The Feedback's Page is the one the iframe already shows.
    listItems[0]!.canonicalUrl = PAGE;
    const w = renderWorkspace(null, PAGE);
    await flush();
    await w.handshake(PAGE);
    const iframe = w.frame();
    fireEvent.click(screen.getByRole("button", { name: /^Recreate “/ }));
    await flush();
    expect(w.frame()).toBe(iframe);
    expect(replace).toHaveBeenCalledExactlyOnceWith(`/?recreate=${FID}`, { scroll: false });
    expect(screen.getByTestId("recreate-size").textContent).toBe("Recreating at 800 × 600");
    expect(w.sent()).toEqual([
      createBridgeMessage("scroll.to", { feedbackId: FID, scrollX: 0, scrollY: 640 }),
    ]);
  });
});

describe("Leaving Recreate_Mode", () => {
  const enter = async () => {
    detail = () => json(feedback(env({ colorScheme: "dark" })));
    const w = renderWorkspace(FID);
    await flush();
    return w;
  };

  it("exit removes the scaling, the notice and the parameter, and applies full width", async () => {
    clientWidth = 512;
    const w = await enter();
    expect(screen.getByTestId("environment-mismatch")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Exit recreate" }));
    expect(screen.queryByTestId("recreate-toolbar")).toBeNull();
    expect(screen.queryByTestId("environment-mismatch")).toBeNull();
    expect(w.frame().style.transform).toBe("");
    expect(w.frame().style.width).toBe("100%");
    expect(replace).toHaveBeenCalledExactlyOnceWith("/", { scroll: false });
    expect(screen.getByRole("button", { name: "Full width" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  it("selecting a preset leaves Recreate_Mode and applies that preset", async () => {
    const w = await enter();
    fireEvent.click(screen.getByRole("button", { name: "Mobile 375px" }));
    expect(screen.queryByTestId("recreate-toolbar")).toBeNull();
    expect(w.frame().style.width).toBe("375px");
    expect(replace).toHaveBeenCalledExactlyOnceWith("/", { scroll: false });
  });
});

describe("Recreate_Mode not found", () => {
  const MESSAGE = /feedback to recreate was not found/i;

  it("shows the message and loads the Base_URL for a value that is not a UUID", async () => {
    const w = renderWorkspace("not-a-uuid");
    await flush();
    expect(screen.getByText(MESSAGE)).toBeTruthy();
    expect(w.frame().getAttribute("src")).toBe(`${SITE}/`);
    expect(screen.queryByTestId("recreate-toolbar")).toBeNull();
  });

  it("shows the message and loads the Base_URL for an unknown or deleted Feedback", async () => {
    const w = renderWorkspace(FID);
    await flush();
    expect(screen.getByText(MESSAGE)).toBeTruthy();
    expect(w.frame().getAttribute("src")).toBe(`${SITE}/`);
    expect(screen.queryByTestId("recreate-toolbar")).toBeNull();
  });
});

describe("Environment_Mismatch_Notice", () => {
  it("lists captured and current values that differ and says they cannot be reproduced", async () => {
    detail = () =>
      json(feedback(env({ browserName: "Firefox", devicePixelRatio: 2, colorScheme: "dark" })));
    renderWorkspace(FID);
    await flush();
    const notice = screen.getByTestId("environment-mismatch");
    expect(notice.textContent).toMatch(/cannot be reproduced inside the iframe/);
    expect(notice.textContent).toContain("Browser: captured Firefox, current Chrome");
    expect(notice.textContent).toContain("Device pixel ratio: captured 2, current 1");
    expect(notice.textContent).toContain("Color scheme: captured dark, current light");
    expect(notice.textContent).not.toContain("Operating system");
  });

  it("shows no notice when nothing differs or no snapshot was captured", async () => {
    const current = readCurrentEnvironment(window);
    detail = () =>
      json(
        feedback(
          env({
            browserName: current.browserName,
            browserVersion: current.browserVersion,
            osName: current.osName,
            devicePixelRatio: current.devicePixelRatio,
            colorScheme: current.colorScheme,
          }),
        ),
      );
    renderWorkspace(FID);
    await flush();
    expect(screen.getByTestId("recreate-toolbar")).toBeTruthy();
    expect(screen.queryByTestId("environment-mismatch")).toBeNull();
    cleanup();
    detail = () => json(feedback(null));
    renderWorkspace(FID);
    await flush();
    expect(screen.getByTestId("recreate-toolbar")).toBeTruthy();
    expect(screen.queryByTestId("environment-mismatch")).toBeNull();
  });
});

describe("Embed fallback in Recreate_Mode", () => {
  it("adds the captured size and scroll position and opens the Feedback Page", async () => {
    detail = () => json(feedback(env()));
    renderWorkspace(FID);
    await flush();
    await act(async () => void (await vi.advanceTimersByTimeAsync(EMBED_FALLBACK_MS)));
    expect(screen.getByText(/cannot be embedded/)).toBeTruthy();
    expect(
      screen.getByText("Captured viewport 1024 × 768 and scroll position 0, 640."),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open in new tab" }).getAttribute("href")).toBe(PAGE);
  });
});
