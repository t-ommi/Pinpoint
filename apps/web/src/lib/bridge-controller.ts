// Review_Workspace end of the postMessage Bridge (Req 26.2, 26.3, 26.5 to 26.7, 26.9).
// Framework-agnostic so the Review_Workspace page (task 14.13) can drive it from React.
//
// Receive rules: every message must come from the iframe's window and from an origin that
// `isOriginAllowed` accepts for the Project, and pass the shared receive filter (schema and
// protocol version 1). The first valid `handshake.request` records its origin; every later
// message must come from that origin, and every message the workspace sends is posted to the
// iframe window with that origin as the target, never `*`. Until a handshake from an allowed
// origin succeeds, nothing is sent.
//
// Handshake: on a valid `handshake.request` the controller fetches a Review_Token through the
// Session (`POST /api/projects/:pid/review-token`) and replies with `handshake.ack`. A
// `token.request` is answered with `token.update` the same way.
//
// Markup messages (annotation-tools Req 9.3, 16.16, 19.7): the Widget announces `capabilities`
// once it is connected. The controller answers the first one per handshake with its own
// `capabilities` and sends `markup.edit.start` and `reattach.item.start` only after that. An mvp
// Widget never announces, so it never receives a message type it does not know, and the mvp
// message sequence is unchanged.
import {
  createBridgeMessage,
  createCapabilityGate,
  isOriginAllowed,
  MARKUP_CAPABILITY_VERSION,
  receiveBridgeMessage,
  ReviewTokenResponseSchema,
  type BridgeMessage,
  type BridgeMessageType,
  type BridgePayload,
  type ReviewTokenResponse,
} from "@pinpoint/shared";

export type ReviewTokenFetcher = () => Promise<ReviewTokenResponse>;

export interface BridgeControllerHandlers {
  /** A valid `handshake.request` arrived (Req 27.7 removes the embed fallback on this). */
  onHandshakeRequest?(info: { origin: string; pageUrl: string }): void;
  /** `handshake.ack` was posted; the Bridge is connected. */
  onConnected?(info: { origin: string }): void;
  /** Fetching a Review_Token for `handshake.ack` or `token.update` failed. */
  onTokenError?(error: unknown): void;
  onPageChanged?(canonicalUrl: string): void;
  onFeedbackState?(items: BridgePayload<"feedback.state">["items"]): void;
  onPinActivated?(feedbackId: string): void;
  onReviewModeChanged?(payload: BridgePayload<"reviewMode.changed">): void;
  onFeedbackCreated?(feedbackId: string): void;
  onFeedbackReattached?(feedbackId: string): void;
  /** The Widget announced Markup support with `capabilities` (once per handshake). */
  onCapabilities?(payload: BridgePayload<"capabilities">): void;
  onMarkupState?(items: BridgePayload<"feedback.markupState">["items"]): void;
  onMarkupEdited?(feedbackId: string): void;
}

export interface BridgeControllerOptions extends BridgeControllerHandlers {
  /** Window that receives `message` events (the workspace window). */
  window: Pick<Window, "addEventListener" | "removeEventListener">;
  /** The iframe's `contentWindow`, read on every event so a remounted iframe is picked up. */
  getFrameWindow: () => Window | null;
  /** The Project's Base_URL and Allowed_Origins (Req 26.3). */
  baseUrl: string;
  allowedOrigins: readonly string[];
  fetchToken: ReviewTokenFetcher;
  /** Development-only warning for invalid messages (Req 26.6). */
  warn?: (message: string) => void;
}

export interface BridgeController {
  /** True once `handshake.ack` has been posted for the current iframe document. */
  readonly connected: boolean;
  /** The recorded iframe origin, or `null` before a valid handshake. */
  readonly origin: string | null;
  setReviewMode(on: boolean): void;
  selectThread(feedbackId: string): void;
  /** Recreate_Mode: asks the Widget to scroll to a captured position (Req 4.6). */
  scrollTo(feedbackId: string, scrollX: number, scrollY: number): void;
  startReattach(feedbackId: string): void;
  refreshFeedback(): void;
  /** True once the Widget of the current handshake announced `capabilities`. */
  readonly markupSupported: boolean;
  /** `markup.edit.start`; dropped unless `markupSupported`. */
  startMarkupEdit(feedbackId: string): void;
  /** `reattach.item.start` for Group_Item `itemIndex` (1 or higher); dropped unless `markupSupported`. */
  startItemReattach(feedbackId: string, itemIndex: number): void;
  /** Forgets the handshake, e.g. when the page assigns a new iframe `src`. */
  reset(): void;
  /** Removes the listener. Later calls are no-ops. Idempotent. */
  destroy(): void;
}

/** `fetchToken` over the Session-authenticated review-token route. */
export function createReviewTokenFetcher(
  projectId: string,
  fetchImpl: typeof fetch = fetch,
): ReviewTokenFetcher {
  const url = `/api/projects/${encodeURIComponent(projectId)}/review-token`;
  return async () => {
    const res = await fetchImpl(url, {
      method: "POST",
      credentials: "same-origin",
      headers: { Accept: "application/json" },
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`Review token request failed with status ${res.status}.`);
    const parsed = ReviewTokenResponseSchema.safeParse(await res.json());
    if (!parsed.success) throw new Error("Unexpected review token response.");
    return parsed.data;
  };
}

export function createBridgeController(options: BridgeControllerOptions): BridgeController {
  const { window: win, getFrameWindow, baseUrl, allowedOrigins, fetchToken, warn } = options;
  let origin: string | null = null;
  let connected = false;
  let destroyed = false;
  // Bumped by reset(), destroy() and every new handshake so stale token replies are dropped.
  let generation = 0;
  // Per handshake: the Widget's `capabilities` opens the new message types (Req 9.3).
  const gate = createCapabilityGate();

  const allowed = (candidate: string) => isOriginAllowed(candidate, baseUrl, allowedOrigins);

  const post = <T extends BridgeMessageType>(type: T, payload: BridgePayload<T>): boolean => {
    const target = getFrameWindow();
    // No recorded origin means no allowed handshake: send nothing (Req 26.3).
    if (destroyed || origin === null || target === null || !allowed(origin)) return false;
    try {
      target.postMessage(createBridgeMessage(type, payload), origin);
      return true;
    } catch {
      return false;
    }
  };

  const withToken = (reply: (token: ReviewTokenResponse) => void) => {
    const current = generation;
    fetchToken().then(
      (token) => {
        if (!destroyed && current === generation) reply(token);
      },
      (error: unknown) => {
        if (!destroyed && current === generation) options.onTokenError?.(error);
      },
    );
  };

  const onHandshake = (from: string, pageUrl: string) => {
    generation++;
    origin = from;
    connected = false;
    gate.reset();
    options.onHandshakeRequest?.({ origin: from, pageUrl });
    withToken((token) => {
      if (post("handshake.ack", token)) {
        connected = true;
        options.onConnected?.({ origin: from });
      }
    });
  };

  const dispatch = (message: BridgeMessage, from: string) => {
    if (message.type === "handshake.request") {
      onHandshake(from, message.payload.pageUrl);
      return;
    }
    // Everything else only from the recorded origin of a completed handshake.
    if (!connected || from !== origin) return;
    switch (message.type) {
      case "token.request":
        withToken((token) => void post("token.update", token));
        break;
      case "page.changed":
        options.onPageChanged?.(message.payload.canonicalUrl);
        break;
      case "feedback.state":
        options.onFeedbackState?.(message.payload.items);
        break;
      case "pin.activated":
        options.onPinActivated?.(message.payload.feedbackId);
        break;
      case "reviewMode.changed":
        options.onReviewModeChanged?.(message.payload);
        break;
      case "feedback.created":
        options.onFeedbackCreated?.(message.payload.feedbackId);
        break;
      case "feedback.reattached":
        options.onFeedbackReattached?.(message.payload.feedbackId);
        break;
      case "capabilities": {
        const first = !gate.hasPeerCapabilities();
        gate.receive(message);
        if (first) {
          post("capabilities", { markup: MARKUP_CAPABILITY_VERSION });
          options.onCapabilities?.(message.payload);
        }
        break;
      }
      case "feedback.markupState":
        options.onMarkupState?.(message.payload.items);
        break;
      case "feedback.markupEdited":
        options.onMarkupEdited?.(message.payload.feedbackId);
        break;
      default:
        // Workspace-to-widget types are not meant for the workspace.
        break;
    }
  };

  const onMessage = (event: MessageEvent) => {
    const received = receiveBridgeMessage(event, {
      expectedOrigin: allowed,
      expectedSource: getFrameWindow(),
      warn,
    });
    if (received.ok) dispatch(received.value, event.origin);
  };
  win.addEventListener("message", onMessage);

  return {
    get connected() {
      return connected;
    },
    get origin() {
      return origin;
    },
    // Commands wait for a completed handshake; before that they are dropped.
    setReviewMode: (on) => void (connected && post("reviewMode.set", { on })),
    selectThread: (feedbackId) => void (connected && post("thread.select", { feedbackId })),
    scrollTo: (feedbackId, scrollX, scrollY) =>
      void (connected && post("scroll.to", { feedbackId, scrollX, scrollY })),
    startReattach: (feedbackId) => void (connected && post("reattach.start", { feedbackId })),
    refreshFeedback: () => void (connected && post("feedback.refresh", {})),
    get markupSupported() {
      return connected && gate.hasPeerCapabilities();
    },
    startMarkupEdit(feedbackId) {
      if (connected && gate.canSend("markup.edit.start")) post("markup.edit.start", { feedbackId });
    },
    startItemReattach(feedbackId, itemIndex) {
      if (!connected || !gate.canSend("reattach.item.start")) return;
      // Index 0 is the Primary_Item, which uses `reattach.start` (design "Bridge additions").
      if (!Number.isInteger(itemIndex) || itemIndex < 1) return;
      post("reattach.item.start", { feedbackId, itemIndex });
    },
    reset() {
      generation++;
      origin = null;
      connected = false;
      gate.reset();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      generation++;
      origin = null;
      connected = false;
      gate.reset();
      win.removeEventListener("message", onMessage);
    },
  };
}
