// Receive filter shared by both Bridge endpoints (Req 26.5 to 26.7, design "Bridge protocol").
// The checks run in a fixed order and stop at the first failure:
//   1. `event.origin` must be accepted by the expected-origin check and `event.source` must be
//      the expected window. Discarded silently.
//   2. `parseBridgeMessage(event.data)`. A schema failure is discarded and reported to the
//      injected development warning, naming the message `type` when it is a string.
//   3. A different protocol version is discarded.
// The function is pure: it posts nothing and changes no state, so a discarded message cannot
// trigger a handler or a reply. The caller decides whether the warning is shown (development
// builds only), because this package does not read `process.env`.
import { parseBridgeMessage, type BridgeMessage } from "./bridge";
import type { Result } from "./result";

/** The parts of a `MessageEvent` the filter reads. */
export interface BridgeEventLike {
  readonly origin: string;
  readonly source: unknown;
  readonly data: unknown;
}

export type BridgeDiscardReason =
  "unexpected_origin" | "unexpected_source" | "invalid_message" | "unsupported_version";

export interface BridgeDiscard {
  readonly reason: BridgeDiscardReason;
  /** The `type` of the rejected data when it is a string and the sender checks passed. */
  readonly messageType: string | null;
}

export interface BridgeReceiveOptions {
  /** The single accepted origin, or a predicate over `event.origin`. */
  readonly expectedOrigin: string | ((origin: string) => boolean);
  /** The window that must be `event.source`. `null` or `undefined` accepts nothing. */
  readonly expectedSource: unknown;
  /**
   * Called once for a message from the expected sender that fails schema validation (Req 26.6).
   * Pass it only in development builds.
   */
  readonly warn?: (message: string) => void;
}

/** Text of the development-only warning for a message that failed validation. */
export function bridgeWarningText(messageType: string | null): string {
  return messageType === null
    ? "[Pinpoint] Discarded an invalid Bridge message."
    : `[Pinpoint] Discarded an invalid Bridge message of type "${messageType}".`;
}

function originAccepted(expected: BridgeReceiveOptions["expectedOrigin"], origin: unknown) {
  if (typeof origin !== "string" || origin === "" || origin === "null") return false;
  return typeof expected === "function" ? expected(origin) : origin === expected;
}

export function receiveBridgeMessage(
  event: BridgeEventLike,
  options: BridgeReceiveOptions,
): Result<BridgeMessage, BridgeDiscard> {
  if (!originAccepted(options.expectedOrigin, event.origin)) {
    return { ok: false, error: { reason: "unexpected_origin", messageType: null } };
  }
  const source = options.expectedSource;
  if (source === null || source === undefined || event.source !== source) {
    return { ok: false, error: { reason: "unexpected_source", messageType: null } };
  }
  const parsed = parseBridgeMessage(event.data);
  if (parsed.ok) return parsed;
  const { reason, messageType } = parsed.error;
  if (reason === "invalid_message") options.warn?.(bridgeWarningText(messageType));
  return { ok: false, error: { reason, messageType } };
}
