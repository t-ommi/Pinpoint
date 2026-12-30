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
      { data: createBridgeMessage("capabilities", { markup: 1 }), target: APP },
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

  it("sends Markup messages only after the workspace's capabilities", async () => {
    const { widgetWin, sent, deliver } = framedWidget();
    const pending = connectBridge({
      window: widgetWin,
      appOrigin: APP,
      pageUrl: "https://s.test/",
    });
    deliver(createBridgeMessage("handshake.ack", TOKEN));
    const panel = (await pending)!.panel;
    const edits = vi.fn();
    const items = vi.fn();
    panel.onMarkupEditRequested(edits);
    panel.onItemReattachRequested(items);

    panel.notifyMarkupState([{ feedbackId: FEEDBACK_ID, moved: true, groupItemsLocated: [false] }]);
    panel.notifyMarkupEdited(FEEDBACK_ID);
    expect(sent.map((s) => s.data.type)).toEqual(["handshake.request", "capabilities"]);

    const state = createBridgeMessage("feedback.markupState", {
      items: [{ id: FEEDBACK_ID, moved: true, groupItems: [{ located: false }] }],
    });
    deliver(createBridgeMessage("capabilities", { markup: 1 }));
    expect(sent.slice(2).map((s) => s.data)).toEqual([state]);
    panel.notifyMarkupState([{ feedbackId: FEEDBACK_ID, moved: false }]);
    panel.notifyMarkupEdited(FEEDBACK_ID);
    expect(sent.slice(3).map((s) => s.data)).toEqual([
      createBridgeMessage("feedback.markupState", { items: [{ id: FEEDBACK_ID, moved: false }] }),
      createBridgeMessage("feedback.markupEdited", { feedbackId: FEEDBACK_ID }),
    ]);

    deliver(createBridgeMessage("markup.edit.start", { feedbackId: FEEDBACK_ID }));
    deliver(createBridgeMessage("reattach.item.start", { feedbackId: FEEDBACK_ID, itemIndex: 2 }));
    expect(edits).toHaveBeenCalledExactlyOnceWith(FEEDBACK_ID);
    expect(items).toHaveBeenCalledExactlyOnceWith(FEEDBACK_ID, 2);
    panel.destroy();
  });

  it("keeps working with an old workspace that never sends capabilities", async () => {
    const { widgetWin, sent, deliver } = framedWidget();
    const pending = connectBridge({
      window: widgetWin,
      appOrigin: APP,
      pageUrl: "https://s.test/",
    });
    deliver(createBridgeMessage("handshake.ack", TOKEN));
    const panel = (await pending)!.panel;
    const selected = vi.fn();
    const reattach = vi.fn();
    const reviewMode = vi.fn();
    const refresh = vi.fn();
    panel.onThreadSelected(selected);
    panel.onReattachRequested(reattach);
    panel.onReviewModeRequested(reviewMode);
    panel.onRefreshRequested(refresh);

    // Markup sends are dropped silently; existing sends go out unchanged.
    panel.showFeedbackList([
      { feedback: { id: FEEDBACK_ID } as never, pinNumber: 1, located: true },
    ] as never);
    panel.notifyMarkupState([{ feedbackId: FEEDBACK_ID, moved: true }]);
    panel.notifyMarkupEdited(FEEDBACK_ID);
    panel.openThread(FEEDBACK_ID);
    panel.notifyReviewMode(true);
    panel.notifyFeedbackChanged({ kind: "created", feedbackId: FEEDBACK_ID } as never);
    panel.notifyPageChanged("https://s.test/next");
    expect(sent.map((s) => s.data)).toEqual([
      createBridgeMessage("handshake.request", { pageUrl: "https://s.test/" }),
      createBridgeMessage("capabilities", { markup: 1 }),
      createBridgeMessage("feedback.state", {
        items: [{ id: FEEDBACK_ID, pinNumber: 1, located: true }],
      }),
      createBridgeMessage("pin.activated", { feedbackId: FEEDBACK_ID }),
      createBridgeMessage("reviewMode.changed", { on: true }),
      createBridgeMessage("feedback.created", { feedbackId: FEEDBACK_ID }),
      createBridgeMessage("page.changed", { canonicalUrl: "https://s.test/next" }),
    ]);

    // Existing workspace-to-Widget messages are still handled.
    deliver(createBridgeMessage("thread.select", { feedbackId: FEEDBACK_ID }));
    deliver(createBridgeMessage("reattach.start", { feedbackId: FEEDBACK_ID }));
    deliver(createBridgeMessage("reviewMode.set", { on: false }));
    deliver(createBridgeMessage("feedback.refresh", {}));
    expect(selected).toHaveBeenCalledExactlyOnceWith(FEEDBACK_ID);
    expect(reattach).toHaveBeenCalledExactlyOnceWith(FEEDBACK_ID);
    expect(reviewMode).toHaveBeenCalledExactlyOnceWith(false);
    expect(refresh).toHaveBeenCalledOnce();
    expect(sent.filter((s) => s.data.type === "capabilities")).toHaveLength(1);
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
