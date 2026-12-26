// Bridge tests for the Widget end (task 14.14; Req 26.4, 26.8, 26.10, 26.11). The Widget runs in
// a jsdom iframe and the test window plays the Review_Workspace parent. Every `postMessage` on
// the parent window and on the Widget's own window is spied: no call may use `*`, and every call
// must go to the parent with the Pinpoint_App origin as the target.
import { createBridgeMessage, type BridgeMessage } from "@pinpoint/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bootstrap, TOKEN_REFRESH_LEAD_MS } from "../src/bootstrap";
import { HANDSHAKE_TIMEOUT_MS } from "../src/bridge-panel";
import { LAUNCHER_TAG } from "../src/launcher";
import { tokenKey } from "../src/storage";

const APP = "https://app.example.test";
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse("2026-01-01T00:00:00.000Z") });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

function framedWidget() {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const widgetWin = frame.contentWindow as Window;
  const parentWin = widgetWin.parent;
  const sent: Array<{ data: BridgeMessage; target: unknown }> = [];
  const record = ((data: BridgeMessage, target: unknown) => {
    sent.push({ data, target });
  }) as typeof window.postMessage;
  const parentPost = vi.spyOn(parentWin, "postMessage").mockImplementation(record);
  const selfPost = vi.spyOn(widgetWin, "postMessage").mockImplementation(() => {});
  // The Annotation_Package's UiRoot uses a closed shadow root; keep a handle for assertions.
  const shadows: ShadowRoot[] = [];
  const ElementCtor = (widgetWin as Window & typeof globalThis).Element;
  const attach = ElementCtor.prototype.attachShadow;
  vi.spyOn(ElementCtor.prototype, "attachShadow").mockImplementation(function (
    this: Element,
    init: ShadowRootInit,
  ) {
    const root = attach.call(this, init);
    shadows.push(root);
    return root;
  });
  const deliver = (data: unknown, origin = APP, source: Window | null = parentWin) =>
    widgetWin.dispatchEvent(new MessageEvent("message", { data, origin, source }));

  const script = widgetWin.document.createElement("script");
  script.setAttribute("src", `${APP}/widget.js`);
  script.setAttribute("data-project-id", PROJECT_ID);
  widgetWin.document.head.append(script);
  const fetchImpl = vi.fn(
    async () =>
      new Response(JSON.stringify({ items: [] }), {
        headers: { "Content-Type": "application/json" },
      }),
  );
  const start = () =>
    bootstrap({
      window: widgetWin,
      currentScript: script,
      fetch: fetchImpl as unknown as typeof fetch,
      console: { error: vi.fn(), warn: vi.fn() },
    });

  const expectTargetsOnlyApp = () => {
    expect(selfPost).not.toHaveBeenCalled();
    expect(parentPost).toHaveBeenCalled();
    for (const { target } of sent) {
      expect(target).not.toBe("*");
      expect(target).toBe(APP);
    }
  };
  return { widgetWin, sent, shadows, deliver, start, fetchImpl, expectTargetsOnlyApp };
}

describe("Widget Bridge handshake", () => {
  it("uses the In_Page_Panel with its toggle when no ack arrives within 3 seconds", async () => {
    const w = framedWidget();
    const instance = w.start();
    expect(instance).not.toBeNull();
    expect(w.sent.map((s) => s.data)).toEqual([
      createBridgeMessage("handshake.request", { pageUrl: w.widgetWin.location.href }),
    ]);
    let settled: string | null = null;
    void instance!.panelReady.then((kind) => (settled = kind));

    await vi.advanceTimersByTimeAsync(HANDSHAKE_TIMEOUT_MS - 1);
    expect(settled).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe("in-page");
    expect(instance!.panelKind).toBe("in-page");

    // The launcher's Review_Mode toggle and the In_Page_Panel's toggle are in the page.
    expect(w.widgetWin.document.querySelector(LAUNCHER_TAG)).not.toBeNull();
    expect(instance!.launcher.button.isConnected).toBe(true);
    const panelToggle = w.shadows
      .map((root) => root.querySelector('button[aria-controls="pp-panel-body"]'))
      .find((node) => node !== null);
    expect(panelToggle).toBeTruthy();

    // A late ack is ignored: no Bridge PanelHost, no token stored.
    w.deliver(
      createBridgeMessage("handshake.ack", {
        reviewToken: "h.late.s",
        expiresAt: "2026-01-01T01:00:00.000Z",
      }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(instance!.panelKind).toBe("in-page");
    expect(w.widgetWin.sessionStorage.getItem(tokenKey(PROJECT_ID))).toBeNull();
    expect(w.sent).toHaveLength(1);
    w.expectTargetsOnlyApp();
    instance!.destroy();
  });

  it("ignores an ack from another origin or window and then falls back", async () => {
    const w = framedWidget();
    const instance = w.start();
    const token = { reviewToken: "h.evil.s", expiresAt: "2026-01-01T01:00:00.000Z" };
    w.deliver(createBridgeMessage("handshake.ack", token), "https://evil.test");
    w.deliver(createBridgeMessage("handshake.ack", token), APP, w.widgetWin);
    w.deliver({ ...createBridgeMessage("handshake.ack", token), v: 2 });
    await vi.advanceTimersByTimeAsync(HANDSHAKE_TIMEOUT_MS);
    await expect(instance!.panelReady).resolves.toBe("in-page");
    expect(w.widgetWin.sessionStorage.getItem(tokenKey(PROJECT_ID))).toBeNull();
    w.expectTargetsOnlyApp();
    instance!.destroy();
  });

  it("handshake.ack hands over the token; token.request before expiry gets token.update", async () => {
    const w = framedWidget();
    const instance = w.start();
    // Expires within the refresh lead, so token.request is sent right after the ack.
    const first = {
      reviewToken: "h.first.s",
      expiresAt: new Date(Date.now() + TOKEN_REFRESH_LEAD_MS).toISOString(),
    };
    const second = {
      reviewToken: "h.second.s",
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    };
    w.deliver(createBridgeMessage("handshake.ack", first));
    await expect(instance!.panelReady).resolves.toBe("bridge");
    expect(w.widgetWin.sessionStorage.getItem(tokenKey(PROJECT_ID))).toBe(first.reviewToken);

    await vi.advanceTimersByTimeAsync(0);
    expect(w.sent.map((s) => s.data.type)).toContain("token.request");
    w.deliver(createBridgeMessage("token.update", second));
    expect(w.widgetWin.sessionStorage.getItem(tokenKey(PROJECT_ID))).toBe(second.reviewToken);
    expect(instance!.auth.isSignedIn()).toBe(true);

    expect(w.sent[0]?.data.type).toBe("handshake.request");
    w.expectTargetsOnlyApp();
    instance!.destroy();
  });
});
