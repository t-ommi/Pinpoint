// Basic tests for the Widget Bridge PanelHost (Req 26.4, 26.8, 26.10, 26.11). Task 14.14 adds
// the full Bridge tests.
import { createBridgeMessage, type BridgeMessage } from "@pinpoint/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bootstrap } from "../src/bootstrap";
import { connectBridge } from "../src/bridge-panel";
import { tokenKey } from "../src/storage";

const APP = "https://app.example.test";
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const FEEDBACK_ID = "33333333-3333-4333-8333-333333333333";
const TOKEN = { reviewToken: "header.payload.signature", expiresAt: "2026-01-01T01:00:00.000Z" };

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

/** The Widget runs in an iframe; the test window plays the Review_Workspace parent. */
function framedWidget() {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const widgetWin = frame.contentWindow as Window;
  const parentWin = widgetWin.parent;
  const sent: Array<{ data: BridgeMessage; target: string }> = [];
  vi.spyOn(parentWin, "postMessage").mockImplementation(((data: BridgeMessage, target: string) => {
    sent.push({ data, target });
  }) as typeof window.postMessage);
  const deliver = (data: unknown, origin = APP, source: Window | null = parentWin) =>
    widgetWin.dispatchEvent(new MessageEvent("message", { data, origin, source }));
  return { widgetWin, sent, deliver };
}

describe("connectBridge", () => {
  it("resolves to null without posting when not framed", async () => {
    const spy = vi.spyOn(window, "postMessage");
    await expect(connectBridge({ window, appOrigin: APP, pageUrl: location.href })).resolves.toBe(
      null,
    );
    expect(spy).not.toHaveBeenCalled();
  });

  it("sends handshake.request to the app origin and connects on handshake.ack", async () => {
    const { widgetWin, sent, deliver } = framedWidget();
    const pending = connectBridge({
      window: widgetWin,
      appOrigin: APP,
      pageUrl: "https://site.test/a",
    });
    expect(sent).toEqual([
      {
        data: createBridgeMessage("handshake.request", { pageUrl: "https://site.test/a" }),
        target: APP,
      },
    ]);
    // Wrong origin and wrong source are ignored.
    deliver(createBridgeMessage("handshake.ack", TOKEN), "https://evil.test");
    deliver(createBridgeMessage("handshake.ack", TOKEN), APP, widgetWin);
    deliver(createBridgeMessage("handshake.ack", TOKEN));
    const connection = await pending;
    expect(connection?.token).toEqual(TOKEN);
    const panel = connection!.panel;
    expect(panel.kind).toBe("bridge");

    panel.openThread(FEEDBACK_ID);
    panel.requestToken();
    expect(sent.slice(1)).toEqual([
      { data: createBridgeMessage("pin.activated", { feedbackId: FEEDBACK_ID }), target: APP },
      { data: createBridgeMessage("token.request", {}), target: APP },
    ]);
    expect(sent.every((s) => s.target !== "*")).toBe(true);

    const tokens = vi.fn();
    const selected = vi.fn();
    panel.onTokenUpdate(tokens);
    panel.onThreadSelected(selected);
    deliver(createBridgeMessage("token.update", TOKEN));
    deliver(createBridgeMessage("thread.select", { feedbackId: FEEDBACK_ID }));
    deliver({ ...createBridgeMessage("thread.select", { feedbackId: FEEDBACK_ID }), v: 2 });
    expect(tokens).toHaveBeenCalledExactlyOnceWith(TOKEN);
    expect(selected).toHaveBeenCalledExactlyOnceWith(FEEDBACK_ID);
    panel.destroy();
  });

  it("forwards a valid scroll.to and sends scroll.applied (Req 4.6, 4.16)", async () => {
    const { widgetWin, sent, deliver } = framedWidget();
    const pending = connectBridge({
      window: widgetWin,
      appOrigin: APP,
      pageUrl: "https://s.test/",
    });
    deliver(createBridgeMessage("handshake.ack", TOKEN));
    const panel = (await pending)!.panel;
    const scroll = vi.fn();
    panel.onScrollRequested?.(scroll);
    const request = { feedbackId: FEEDBACK_ID, scrollX: 0, scrollY: 1200 };
    deliver(createBridgeMessage("scroll.to", request), "https://evil.test");
    deliver({ ...createBridgeMessage("scroll.to", request), payload: { ...request, scrollY: -1 } });
    deliver(createBridgeMessage("scroll.to", request));
    expect(scroll).toHaveBeenCalledExactlyOnceWith(request);

    panel.notifyScrollApplied?.(FEEDBACK_ID);
    expect(sent.at(-1)).toEqual({
      data: createBridgeMessage("scroll.applied", { feedbackId: FEEDBACK_ID }),
      target: APP,
    });
    panel.destroy();
  });

  it("bootstrap stores the ack token and switches to the Bridge PanelHost", async () => {
    const { widgetWin, sent, deliver } = framedWidget();
    const script = widgetWin.document.createElement("script");
    script.setAttribute("src", `${APP}/widget.js`);
    script.setAttribute("data-project-id", PROJECT_ID);
    widgetWin.document.head.append(script);
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ items: [] }), {
        headers: { "Content-Type": "application/json" },
      })) as unknown as typeof fetch;
    const instance = bootstrap({ window: widgetWin, currentScript: script, fetch: fetchImpl });
    expect(instance?.panelKind).toBe("in-page");
    expect(sent[0]?.data.type).toBe("handshake.request");
    deliver(createBridgeMessage("handshake.ack", TOKEN));
    await expect(instance?.panelReady).resolves.toBe("bridge");
    expect(widgetWin.sessionStorage.getItem(tokenKey(PROJECT_ID))).toBe(TOKEN.reviewToken);
    expect(instance?.auth.isSignedIn()).toBe(true);
    instance?.destroy();
  });

  it("falls back to null when no ack arrives in time", async () => {
    const { widgetWin } = framedWidget();
    await expect(
      connectBridge({
        window: widgetWin,
        appOrigin: APP,
        pageUrl: "https://site.test/",
        timeoutMs: 20,
      }),
    ).resolves.toBe(null);
  });
});
