// Bridge and workspace tests for the Review_Workspace end of the Bridge (task 14.14;
// Req 26.2, 26.3, 26.9). Every `postMessage` on the iframe window and the workspace window is
// spied: no call may use `*`, and every call must target the recorded iframe origin.
import { createBridgeMessage, type ReviewTokenResponse } from "@pinpoint/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createBridgeController,
  createReviewTokenFetcher,
  type BridgeControllerOptions,
} from "./bridge-controller";

const SITE = "https://site.example.test";
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const FEEDBACK_ID = "33333333-3333-4333-8333-333333333333";
const TOKEN_1 = { reviewToken: "h.first.s", expiresAt: "2026-01-01T01:00:00.000Z" };
const TOKEN_2 = { reviewToken: "h.second.s", expiresAt: "2026-01-01T02:00:00.000Z" };
const HANDSHAKE = createBridgeMessage("handshake.request", { pageUrl: `${SITE}/` });

type Deferred = { promise: Promise<ReviewTokenResponse>; resolve(t: ReviewTokenResponse): void };
const deferred = (): Deferred => {
  let resolve!: (t: ReviewTokenResponse) => void;
  const promise = new Promise<ReviewTokenResponse>((r) => (resolve = r));
  return { promise, resolve };
};

const controllers: Array<{ destroy(): void }> = [];
afterEach(() => {
  for (const c of controllers.splice(0)) c.destroy();
});

function setup(over: Partial<BridgeControllerOptions> = {}) {
  const host = new EventTarget();
  // `host.postMessage` plays the workspace window: the controller must never post to it.
  const hostPost = vi.fn();
  Object.assign(host, { postMessage: hostPost });
  const frame = { postMessage: vi.fn() };
  const pending: Deferred[] = [];
  const fetchToken = vi.fn(() => {
    const d = deferred();
    pending.push(d);
    return d.promise;
  });
  const controller = createBridgeController({
    window: host as unknown as Window,
    getFrameWindow: () => frame as unknown as Window,
    baseUrl: `${SITE}/`,
    allowedOrigins: [],
    fetchToken,
    ...over,
  });
  controllers.push(controller);
  const deliver = (data: unknown, origin = SITE, source: unknown = frame) =>
    host.dispatchEvent(Object.assign(new Event("message"), { data, origin, source }));
  const flush = () => new Promise((r) => setTimeout(r, 0));
  /** Every target used so far; never `*`, always the iframe origin. */
  const expectTargetsOnly = (origin: string) => {
    expect(hostPost).not.toHaveBeenCalled();
    for (const [, target] of frame.postMessage.mock.calls) {
      expect(target).not.toBe("*");
      expect(target).toBe(origin);
    }
  };
  return { controller, frame, fetchToken, pending, deliver, flush, expectTargetsOnly };
}

describe("workspace Bridge handshake sequence", () => {
  it("handshake.request -> token fetch -> handshake.ack carrying the token", async () => {
    const events: string[] = [];
    const t = setup({
      onHandshakeRequest: () => events.push("handshake.request"),
      onConnected: () => events.push("connected"),
    });
    t.fetchToken.mockImplementation(() => {
      events.push("token fetch");
      const d = deferred();
      t.pending.push(d);
      return d.promise;
    });

    t.deliver(HANDSHAKE);
    expect(events).toEqual(["handshake.request", "token fetch"]);
    // Nothing is posted until the token arrives.
    await t.flush();
    expect(t.frame.postMessage).not.toHaveBeenCalled();
    expect(t.controller.connected).toBe(false);

    t.pending[0]!.resolve(TOKEN_1);
    await t.flush();
    expect(events).toEqual(["handshake.request", "token fetch", "connected"]);
    expect(t.frame.postMessage).toHaveBeenCalledExactlyOnceWith(
      createBridgeMessage("handshake.ack", TOKEN_1),
      SITE,
    );
    expect(t.controller.connected).toBe(true);
    t.expectTargetsOnly(SITE);
  });

  it("answers token.request with token.update carrying a fresh token", async () => {
    const t = setup();
    // Before the handshake, token.request is ignored.
    t.deliver(createBridgeMessage("token.request", {}));
    expect(t.fetchToken).not.toHaveBeenCalled();

    t.deliver(HANDSHAKE);
    t.pending[0]!.resolve(TOKEN_1);
    await t.flush();

    t.deliver(createBridgeMessage("token.request", {}));
    expect(t.fetchToken).toHaveBeenCalledTimes(2);
    t.pending[1]!.resolve(TOKEN_2);
    await t.flush();
    expect(t.frame.postMessage.mock.calls).toEqual([
      [createBridgeMessage("handshake.ack", TOKEN_1), SITE],
      [createBridgeMessage("token.update", TOKEN_2), SITE],
    ]);
    t.expectTargetsOnly(SITE);
  });

  it("posts every command to the recorded origin, never `*`", async () => {
    const other = "https://other.example.test";
    const t = setup({ allowedOrigins: [other] });
    t.deliver(createBridgeMessage("handshake.request", { pageUrl: `${other}/` }), other);
    t.pending[0]!.resolve(TOKEN_1);
    await t.flush();
    expect(t.controller.origin).toBe(other);

    t.controller.setReviewMode(true);
    t.controller.selectThread(FEEDBACK_ID);
    t.controller.startReattach(FEEDBACK_ID);
    t.controller.refreshFeedback();
    t.deliver(createBridgeMessage("token.request", {}), other);
    t.pending[1]!.resolve(TOKEN_2);
    await t.flush();

    expect(t.frame.postMessage.mock.calls.map(([m]) => (m as { type: string }).type)).toEqual([
      "handshake.ack",
      "reviewMode.set",
      "thread.select",
      "reattach.start",
      "feedback.refresh",
      "token.update",
    ]);
    t.expectTargetsOnly(other);
  });
});

describe("workspace Bridge origin checks", () => {
  it("refuses a handshake from an origin outside the Project: no ack, no token fetch", async () => {
    const onHandshakeRequest = vi.fn();
    const t = setup({ allowedOrigins: ["https://other.example.test"], onHandshakeRequest });
    for (const origin of ["https://evil.test", "http://site.example.test", "null"]) {
      t.deliver(HANDSHAKE, origin);
      t.deliver(createBridgeMessage("token.request", {}), origin);
    }
    await t.flush();
    t.controller.setReviewMode(true);
    t.controller.selectThread(FEEDBACK_ID);
    t.controller.refreshFeedback();
    expect(onHandshakeRequest).not.toHaveBeenCalled();
    expect(t.fetchToken).not.toHaveBeenCalled();
    expect(t.frame.postMessage).not.toHaveBeenCalled();
    expect(t.controller.connected).toBe(false);
    expect(t.controller.origin).toBeNull();
  });

  it("ignores a token.request from a disallowed origin after connecting", async () => {
    const t = setup();
    t.deliver(HANDSHAKE);
    t.pending[0]!.resolve(TOKEN_1);
    await t.flush();
    t.deliver(createBridgeMessage("token.request", {}), "https://evil.test");
    t.deliver(HANDSHAKE, "https://evil.test");
    await t.flush();
    expect(t.fetchToken).toHaveBeenCalledOnce();
    expect(t.frame.postMessage).toHaveBeenCalledOnce();
    expect(t.controller.origin).toBe(SITE);
    t.expectTargetsOnly(SITE);
  });
});

describe("workspace Bridge reset", () => {
  it("reset() forgets the handshake and drops a token reply that was in flight", async () => {
    const t = setup();
    t.deliver(HANDSHAKE);
    t.pending[0]!.resolve(TOKEN_1);
    await t.flush();
    expect(t.controller.connected).toBe(true);

    // A token.request is in flight when the page assigns a new iframe src.
    t.deliver(createBridgeMessage("token.request", {}));
    t.controller.reset();
    expect(t.controller.connected).toBe(false);
    expect(t.controller.origin).toBeNull();
    t.pending[1]!.resolve(TOKEN_2);
    await t.flush();
    t.controller.setReviewMode(true);
    t.deliver(createBridgeMessage("token.request", {}));
    expect(t.fetchToken).toHaveBeenCalledTimes(2);
    expect(t.frame.postMessage).toHaveBeenCalledOnce();

    // The new document's handshake connects again.
    t.deliver(HANDSHAKE);
    t.pending[2]!.resolve(TOKEN_2);
    await t.flush();
    expect(t.controller.connected).toBe(true);
    expect(t.frame.postMessage).toHaveBeenLastCalledWith(
      createBridgeMessage("handshake.ack", TOKEN_2),
      SITE,
    );
    t.expectTargetsOnly(SITE);
  });

  it("a pending handshake ack is dropped after reset()", async () => {
    const onConnected = vi.fn();
    const t = setup({ onConnected });
    t.deliver(HANDSHAKE);
    t.controller.reset();
    t.pending[0]!.resolve(TOKEN_1);
    await t.flush();
    expect(onConnected).not.toHaveBeenCalled();
    expect(t.frame.postMessage).not.toHaveBeenCalled();
  });
});

describe("workspace Bridge Markup messages (annotation-tools Req 9.3)", () => {
  const connect = async (t: ReturnType<typeof setup>) => {
    t.deliver(HANDSHAKE);
    t.pending[0]!.resolve(TOKEN_1);
    await t.flush();
  };
  const types = (t: ReturnType<typeof setup>) =>
    t.frame.postMessage.mock.calls.map(([m]) => (m as { type: string }).type);

  it("sends no Markup message to a Widget that never announced capabilities", async () => {
    const t = setup();
    await connect(t);
    t.controller.startMarkupEdit(FEEDBACK_ID);
    t.controller.startItemReattach(FEEDBACK_ID, 1);
    expect(t.controller.markupSupported).toBe(false);
    expect(types(t)).toEqual(["handshake.ack"]);
  });

  it("answers capabilities once, then sends and receives the Markup messages", async () => {
    const onCapabilities = vi.fn();
    const onMarkupState = vi.fn();
    const onMarkupEdited = vi.fn();
    const t = setup({ onCapabilities, onMarkupState, onMarkupEdited });
    await connect(t);
    t.deliver(createBridgeMessage("capabilities", { markup: 1 }));
    t.deliver(createBridgeMessage("capabilities", { markup: 1 }));
    expect(onCapabilities).toHaveBeenCalledOnce();
    expect(t.controller.markupSupported).toBe(true);

    const items = [{ id: FEEDBACK_ID, moved: true, groupItems: [{ located: false }] }];
    t.deliver(createBridgeMessage("feedback.markupState", { items }));
    t.deliver(createBridgeMessage("feedback.markupEdited", { feedbackId: FEEDBACK_ID }));
    expect(onMarkupState).toHaveBeenCalledWith(items);
    expect(onMarkupEdited).toHaveBeenCalledWith(FEEDBACK_ID);

    t.controller.startMarkupEdit(FEEDBACK_ID);
    t.controller.startItemReattach(FEEDBACK_ID, 0);
    t.controller.startItemReattach(FEEDBACK_ID, 2);
    expect(t.frame.postMessage.mock.calls.slice(1)).toEqual([
      [createBridgeMessage("capabilities", { markup: 1 }), SITE],
      [createBridgeMessage("markup.edit.start", { feedbackId: FEEDBACK_ID }), SITE],
      [createBridgeMessage("reattach.item.start", { feedbackId: FEEDBACK_ID, itemIndex: 2 }), SITE],
    ]);

    // A new handshake forgets the Widget's capabilities.
    t.deliver(HANDSHAKE);
    t.pending[1]!.resolve(TOKEN_2);
    await t.flush();
    expect(t.controller.markupSupported).toBe(false);
    t.controller.startMarkupEdit(FEEDBACK_ID);
    expect(types(t).at(-1)).toBe("handshake.ack");
    t.expectTargetsOnly(SITE);
  });
});

describe("createReviewTokenFetcher", () => {
  it("POSTs to the Session-authenticated review-token route and validates the reply", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify(TOKEN_1), { headers: { "content-type": "application/json" } }),
    );
    const fetchToken = createReviewTokenFetcher(PROJECT_ID, fetchImpl as unknown as typeof fetch);
    await expect(fetchToken()).resolves.toEqual(TOKEN_1);
    expect(fetchImpl).toHaveBeenCalledExactlyOnceWith(
      `/api/projects/${PROJECT_ID}/review-token`,
      expect.objectContaining({ method: "POST", credentials: "same-origin" }),
    );
  });

  it("rejects on a non-2xx status or an unexpected body", async () => {
    const unauthorized = createReviewTokenFetcher(
      PROJECT_ID,
      (async () => new Response("{}", { status: 401 })) as unknown as typeof fetch,
    );
    await expect(unauthorized()).rejects.toThrow(/401/);
    const malformed = createReviewTokenFetcher(
      PROJECT_ID,
      (async () => new Response(JSON.stringify({ reviewToken: 1 }))) as unknown as typeof fetch,
    );
    await expect(malformed()).rejects.toThrow(/Unexpected/);
  });
});
