// Widget end of the postMessage Bridge (Req 26.4 to 26.11, 27.3).
//
// When the Widget runs inside a frame it sends `handshake.request` to its parent window with the
// target origin set to the Pinpoint_App origin from the script `src`, never `*`. It then waits
// up to 3 seconds for `handshake.ack`. With an ack, the Bridge PanelHost below forwards panel
// calls to the Review_Workspace and the ack's Review_Token is stored by the caller. Without one,
// or when not framed, `connectBridge` resolves to `null` and the caller keeps the In_Page_Panel.
//
// Every received message passes the shared receive filter first: origin equal to the
// Pinpoint_App origin, source equal to `window.parent`, a valid schema and protocol version 1.
// Anything else is dropped before a handler runs.
import type {
  FeedbackChangeEvent,
  MarkupStateItem,
  PanelFeedbackItem,
  PanelHost,
  ScrollRequest,
  Unsubscribe,
} from "@pinpoint/annotation";
import {
  createBridgeMessage,
  createCapabilityGate,
  MARKUP_CAPABILITY_VERSION,
  MAX_PAGE_URL_LENGTH,
  normalizePageUrl,
  receiveBridgeMessage,
  type BridgeMessage,
  type BridgeMessageType,
  type BridgePayload,
} from "@pinpoint/shared";

/** How long the Widget waits for `handshake.ack` (Req 26.11, assumed). */
export const HANDSHAKE_TIMEOUT_MS = 3000;

export type BridgeToken = BridgePayload<"token.update">;

export interface BridgePanelHost extends PanelHost {
  readonly kind: "bridge";
  /** Sends `page.changed` after SPA navigation inside the iframe (Req 25.8). */
  notifyPageChanged(canonicalUrl: string): void;
  /** Sends `token.request` when the Review_Token expired or the API answered 401. */
  requestToken(): void;
  /** `token.update` from the workspace, and any later `handshake.ack`. */
  onTokenUpdate(cb: (token: BridgeToken) => void): Unsubscribe;
  /** `feedback.refresh` from the workspace (after a Status change or Reply). */
  onRefreshRequested(cb: () => void): Unsubscribe;
  // Markup members (annotation-tools Req 9.2, 16.16, 19.7). Sends wait for the workspace's
  // `capabilities`; the latest Markup state is resent when it arrives.
  notifyMarkupState(items: MarkupStateItem[]): void;
  notifyMarkupEdited(feedbackId: string): void;
  onMarkupEditRequested(cb: (feedbackId: string) => void): Unsubscribe;
  onItemReattachRequested(cb: (feedbackId: string, itemIndex: number) => void): Unsubscribe;
  /** Removes the message listener. Later sends are no-ops. Idempotent. */
  destroy(): void;
}

export interface BridgeConnection {
  readonly panel: BridgePanelHost;
  /** The Review_Token handed over in `handshake.ack` (Req 26.9). */
  readonly token: BridgeToken;
}

export interface ConnectBridgeOptions {
  window: Window;
  /** The Pinpoint_App origin derived from the script `src`. */
  appOrigin: string;
  /** The page URL reported in `handshake.request`. */
  pageUrl: string;
  /** Defaults to HANDSHAKE_TIMEOUT_MS. */
  timeoutMs?: number;
  /** Development-only warning for messages that fail validation (Req 26.6). */
  warn?: (message: string) => void;
}

/** True when the Widget runs in a frame. A throwing `parent` getter counts as not framed. */
export function isFramed(win: Window): boolean {
  try {
    return win.parent !== null && win.parent !== win;
  } catch {
    return false;
  }
}

/** A `pageUrl` that fits the handshake schema: the Canonical_URL, or the raw URL cut to size. */
function handshakePageUrl(raw: string): string {
  const normalized = normalizePageUrl(raw);
  if (normalized.ok) return normalized.value;
  const cut = raw.slice(0, MAX_PAGE_URL_LENGTH);
  return cut === "" ? "about:blank" : cut;
}

type Sender = <T extends BridgeMessageType>(type: T, payload: BridgePayload<T>) => void;

function createSender(win: Window, appOrigin: string, isOpen: () => boolean): Sender {
  return (type, payload) => {
    if (!isOpen()) return;
    try {
      // Only the parent window, only the Pinpoint_App origin (Req 26.4).
      win.parent.postMessage(createBridgeMessage(type, payload), appOrigin);
    } catch {
      // A detached parent cannot receive messages; nothing else to do.
    }
  };
}

function listenerSet<A extends unknown[]>() {
  const set = new Set<(...args: A) => void>();
  return {
    add(cb: (...args: A) => void): Unsubscribe {
      set.add(cb);
      return () => void set.delete(cb);
    },
    emit(...args: A) {
      for (const cb of [...set]) cb(...args);
    },
    clear: () => set.clear(),
  };
}

function createBridgePanel(options: ConnectBridgeOptions): BridgePanelHost {
  const { window: win, appOrigin, warn } = options;
  let open = true;
  // New message types go out only after the workspace's `capabilities` (annotation-tools Req 9.3).
  const gate = createCapabilityGate();
  const post = createSender(win, appOrigin, () => open);
  const send: Sender = (type, payload) => {
    if (gate.canSend(type)) post(type, payload);
  };
  // The latest Markup state, resent once the workspace announces support.
  let markupState: BridgePayload<"feedback.markupState"> | null = null;
  const threadSelected = listenerSet<[string]>();
  const reattach = listenerSet<[string]>();
  const reviewMode = listenerSet<[boolean]>();
  const tokens = listenerSet<[BridgeToken]>();
  const refresh = listenerSet<[]>();
  const scroll = listenerSet<[ScrollRequest]>();
  const markupEdit = listenerSet<[string]>();
  const itemReattach = listenerSet<[string, number]>();

  const dispatch = (message: BridgeMessage) => {
    switch (message.type) {
      case "capabilities":
        gate.receive(message);
        if (markupState) send("feedback.markupState", markupState);
        break;
      case "markup.edit.start":
        markupEdit.emit(message.payload.feedbackId);
        break;
      case "reattach.item.start":
        itemReattach.emit(message.payload.feedbackId, message.payload.itemIndex);
        break;
      case "thread.select":
        threadSelected.emit(message.payload.feedbackId);
        break;
      case "reattach.start":
        reattach.emit(message.payload.feedbackId);
        break;
      case "reviewMode.set":
        reviewMode.emit(message.payload.on);
        break;
      case "feedback.refresh":
        refresh.emit();
        break;
      case "scroll.to":
        // Recreate_Mode: the Annotation_Package scrolls, highlights and answers (Req 4.6).
        scroll.emit({ ...message.payload });
        break;
      case "token.update":
      case "handshake.ack":
        tokens.emit(message.payload);
        break;
      default:
        // Widget-to-workspace types are not meant for the Widget.
        break;
    }
  };

  const onMessage = (event: MessageEvent) => {
    const received = receiveBridgeMessage(event, {
      expectedOrigin: appOrigin,
      expectedSource: win.parent,
      warn,
    });
    if (received.ok) dispatch(received.value);
  };
  win.addEventListener("message", onMessage);
  send("capabilities", { markup: MARKUP_CAPABILITY_VERSION });

  return {
    kind: "bridge",
    showFeedbackList(items: PanelFeedbackItem[]) {
      send("feedback.state", {
        items: items.map((i) => ({
          id: i.feedback.id,
          pinNumber: i.pinNumber,
          located: i.located,
        })),
      });
    },
    openThread(feedbackId) {
      send("pin.activated", { feedbackId });
    },
    onThreadSelected: threadSelected.add,
    onReattachRequested: reattach.add,
    onReviewModeRequested: reviewMode.add,
    notifyReviewMode(on, reattachFeedbackId) {
      send(
        "reviewMode.changed",
        on && reattachFeedbackId !== undefined ? { on, reattachFeedbackId } : { on },
      );
    },
    notifyFeedbackChanged(ev: FeedbackChangeEvent) {
      // Status changes and Replies happen in the workspace sidebar in bridge mode.
      if (ev.kind === "created") send("feedback.created", { feedbackId: ev.feedbackId });
      else if (ev.kind === "reattached") send("feedback.reattached", { feedbackId: ev.feedbackId });
    },
    onScrollRequested: scroll.add,
    notifyScrollApplied(feedbackId) {
      send("scroll.applied", { feedbackId });
    },
    notifyMarkupState(items) {
      markupState = {
        items: items.map((i) => ({
          id: i.feedbackId,
          moved: i.moved,
          ...(i.groupItemsLocated && {
            groupItems: i.groupItemsLocated.map((located) => ({ located })),
          }),
        })),
      };
      send("feedback.markupState", markupState);
    },
    notifyMarkupEdited(feedbackId) {
      send("feedback.markupEdited", { feedbackId });
    },
    onMarkupEditRequested: markupEdit.add,
    onItemReattachRequested: itemReattach.add,
    notifyPageChanged(canonicalUrl) {
      send("page.changed", { canonicalUrl });
    },
    requestToken() {
      send("token.request", {});
    },
    onTokenUpdate: tokens.add,
    onRefreshRequested: refresh.add,
    destroy() {
      if (!open) return;
      open = false;
      win.removeEventListener("message", onMessage);
      for (const set of [
        threadSelected,
        reattach,
        reviewMode,
        tokens,
        refresh,
        scroll,
        markupEdit,
        itemReattach,
      ])
        set.clear();
    },
  };
}

/**
 * Runs the handshake (Req 26.8 to 26.11). Resolves to the Bridge connection on a valid
 * `handshake.ack`, or to `null` when the Widget is not framed or no ack arrives in time.
 */
export function connectBridge(options: ConnectBridgeOptions): Promise<BridgeConnection | null> {
  const { window: win, appOrigin, warn } = options;
  if (!isFramed(win)) return Promise.resolve(null);

  return new Promise((resolve) => {
    let done = false;
    const finish = (token: BridgeToken | null) => {
      if (done) return;
      done = true;
      win.removeEventListener("message", onMessage);
      win.clearTimeout(timer);
      resolve(token === null ? null : { panel: createBridgePanel(options), token });
    };
    const onMessage = (event: MessageEvent) => {
      const received = receiveBridgeMessage(event, {
        expectedOrigin: appOrigin,
        expectedSource: win.parent,
        warn,
      });
      if (received.ok && received.value.type === "handshake.ack") finish(received.value.payload);
    };
    win.addEventListener("message", onMessage);
    const timer = win.setTimeout(() => finish(null), options.timeoutMs ?? HANDSHAKE_TIMEOUT_MS);
    createSender(
      win,
      appOrigin,
      () => !done,
    )("handshake.request", {
      pageUrl: handshakePageUrl(options.pageUrl),
    });
  });
}
