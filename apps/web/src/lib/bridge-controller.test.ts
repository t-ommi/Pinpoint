// Basic tests for the workspace Bridge controller (Req 26.2, 26.3, 26.9). Task 14.14 adds the
// full Bridge and workspace tests.
import { createBridgeMessage } from "@pinpoint/shared";
import { describe, expect, it, vi } from "vitest";
import { createBridgeController, type BridgeControllerOptions } from "./bridge-controller";

const SITE = "https://site.example.test";
const FEEDBACK_ID = "33333333-3333-4333-8333-333333333333";
const TOKEN = { reviewToken: "header.payload.signature", expiresAt: "2026-01-01T01:00:00.000Z" };
const HANDSHAKE = createBridgeMessage("handshake.request", { pageUrl: `${SITE}/` });

function setup(over: Partial<BridgeControllerOptions> = {}) {
  const host = new EventTarget();
  const frame = { postMessage: vi.fn() };
  const fetchToken = vi.fn(async () => TOKEN);
  const controller = createBridgeController({
    window: host as unknown as Window,
    getFrameWindow: () => frame as unknown as Window,
    baseUrl: `${SITE}/`,
    allowedOrigins: [],
    fetchToken,
    ...over,
  });
  const deliver = (data: unknown, origin = SITE, source: unknown = frame) =>
    host.dispatchEvent(Object.assign(new Event("message"), { data, origin, source }));
  const flush = () => new Promise((r) => setTimeout(r, 0));
  return { controller, frame, fetchToken, deliver, flush };
}

describe("createBridgeController", () => {
  it("answers a handshake from an allowed origin with handshake.ack to that origin", async () => {
    const onConnected = vi.fn();
    const { controller, frame, deliver, flush } = setup({ onConnected });
    deliver(HANDSHAKE);
    await flush();
    expect(controller.origin).toBe(SITE);
    expect(controller.connected).toBe(true);
    expect(onConnected).toHaveBeenCalledExactlyOnceWith({ origin: SITE });
    expect(frame.postMessage).toHaveBeenCalledExactlyOnceWith(
      createBridgeMessage("handshake.ack", TOKEN),
      SITE,
    );

    controller.selectThread(FEEDBACK_ID);
    deliver(createBridgeMessage("token.request", {}));
    await flush();
    expect(frame.postMessage.mock.calls.slice(1)).toEqual([
      [createBridgeMessage("thread.select", { feedbackId: FEEDBACK_ID }), SITE],
      [createBridgeMessage("token.update", TOKEN), SITE],
    ]);
    expect(frame.postMessage.mock.calls.every(([, target]) => target !== "*")).toBe(true);
    controller.destroy();
  });

  it("refuses a handshake from a disallowed origin or another window", async () => {
    const { controller, frame, fetchToken, deliver, flush } = setup();
    deliver(HANDSHAKE, "https://evil.test");
    deliver(HANDSHAKE, SITE, {});
    deliver({ ...HANDSHAKE, v: 2 });
    await flush();
    controller.setReviewMode(true);
    expect(controller.connected).toBe(false);
    expect(controller.origin).toBe(null);
    expect(fetchToken).not.toHaveBeenCalled();
    expect(frame.postMessage).not.toHaveBeenCalled();
    controller.destroy();
  });

  it("ignores messages from another allowed origin after the handshake", async () => {
    const onPinActivated = vi.fn();
    const other = "https://other.example.test";
    const { controller, deliver, flush } = setup({ allowedOrigins: [other], onPinActivated });
    deliver(HANDSHAKE);
    await flush();
    deliver(createBridgeMessage("pin.activated", { feedbackId: FEEDBACK_ID }), other);
    deliver(createBridgeMessage("pin.activated", { feedbackId: FEEDBACK_ID }));
    expect(onPinActivated).toHaveBeenCalledExactlyOnceWith(FEEDBACK_ID);
    controller.destroy();
  });

  it("reports a token fetch failure and stays unconnected", async () => {
    const onTokenError = vi.fn();
    const { controller, frame, deliver, flush } = setup({
      fetchToken: vi.fn(async () => {
        throw new Error("401");
      }),
      onTokenError,
    });
    deliver(HANDSHAKE);
    await flush();
    expect(onTokenError).toHaveBeenCalledOnce();
    expect(controller.connected).toBe(false);
    expect(frame.postMessage).not.toHaveBeenCalled();
    controller.destroy();
  });
});
