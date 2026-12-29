// postMessage Bridge between the Review_Workspace and the Widget (Req 26). Every message is an
// envelope `{ ns: "pinpoint", v, type, payload }`; envelopes and payloads are strict, so unknown
// keys fail validation.
import * as z from "zod";
import type { Result } from "./result";
import { MAX_PAGE_URL_LENGTH } from "./url";
import { MAX_REVIEW_TOKEN_LENGTH } from "./widget-auth";

/** Current Bridge protocol version (Req 26.1, assumed). */
export const BRIDGE_PROTOCOL_VERSION = 1;

/** Namespace that marks a `message` event as a Bridge message. */
export const BRIDGE_NAMESPACE = "pinpoint";

const FeedbackIdSchema = z.uuid();
const UrlFieldSchema = z.string().min(1).max(MAX_PAGE_URL_LENGTH);
const TokenPayloadSchema = z.strictObject({
  reviewToken: z.string().min(1).max(MAX_REVIEW_TOKEN_LENGTH),
  expiresAt: z.iso.datetime({ offset: true }),
});
const FeedbackIdPayloadSchema = z.strictObject({ feedbackId: FeedbackIdSchema });
const EmptyPayloadSchema = z.strictObject({});

/** Upper bound of a requested scroll offset in CSS pixels, as in the Environment_Schema (Req 4.16, assumed). */
export const MAX_BRIDGE_SCROLL_OFFSET = 10_000_000;
const ScrollOffsetSchema = z.number().int().min(0).max(MAX_BRIDGE_SCROLL_OFFSET);

function message<T extends string, P extends z.ZodType>(type: T, payload: P) {
  return z.strictObject({
    ns: z.literal(BRIDGE_NAMESPACE),
    v: z.number().int(),
    type: z.literal(type),
    payload,
  });
}

// Widget to workspace
export const HandshakeRequestMessage = message(
  "handshake.request",
  z.strictObject({ pageUrl: UrlFieldSchema }),
);
export const PageChangedMessage = message(
  "page.changed",
  z.strictObject({ canonicalUrl: UrlFieldSchema }),
);
export const FeedbackStateMessage = message(
  "feedback.state",
  z.strictObject({
    items: z.array(
      z.strictObject({
        id: FeedbackIdSchema,
        pinNumber: z.number().int().min(1),
        located: z.boolean(),
      }),
    ),
  }),
);
export const PinActivatedMessage = message("pin.activated", FeedbackIdPayloadSchema);
export const ReviewModeChangedMessage = message(
  "reviewMode.changed",
  z.strictObject({ on: z.boolean(), reattachFeedbackId: FeedbackIdSchema.optional() }),
);
export const FeedbackCreatedMessage = message("feedback.created", FeedbackIdPayloadSchema);
export const FeedbackReattachedMessage = message("feedback.reattached", FeedbackIdPayloadSchema);
export const TokenRequestMessage = message("token.request", EmptyPayloadSchema);
/** The Widget has applied a `scroll.to` request (Req 4.6). */
export const ScrollAppliedMessage = message("scroll.applied", FeedbackIdPayloadSchema);

// Workspace to widget
export const HandshakeAckMessage = message("handshake.ack", TokenPayloadSchema);
export const ReviewModeSetMessage = message("reviewMode.set", z.strictObject({ on: z.boolean() }));
export const ThreadSelectMessage = message("thread.select", FeedbackIdPayloadSchema);
export const ReattachStartMessage = message("reattach.start", FeedbackIdPayloadSchema);
export const FeedbackRefreshMessage = message("feedback.refresh", EmptyPayloadSchema);
export const TokenUpdateMessage = message("token.update", TokenPayloadSchema);
/** Asks the Widget to scroll to a Feedback's captured scroll position in Recreate_Mode (Req 4.6, 4.16). */
export const ScrollToMessage = message(
  "scroll.to",
  z.strictObject({
    feedbackId: FeedbackIdSchema,
    scrollX: ScrollOffsetSchema,
    scrollY: ScrollOffsetSchema,
  }),
);

// Annotation tools (annotation-tools Req 9.3, 16.16, 19.7). New data travels only in these new
// types, so the mvp types and payloads above stay unchanged. Each side sends `capabilities` after
// the handshake and sends the other new types only after the peer's `capabilities` arrived (see
// `createCapabilityGate`).

/** Markup capability level announced in `capabilities`. */
export const MARKUP_CAPABILITY_VERSION = 1;

// Both directions
export const CapabilitiesMessage = message(
  "capabilities",
  z.strictObject({ markup: z.number().int().min(1) }),
);

// Widget to workspace
export const FeedbackMarkupStateMessage = message(
  "feedback.markupState",
  z.strictObject({
    items: z.array(
      z.strictObject({
        id: FeedbackIdSchema,
        moved: z.boolean(),
        groupItems: z.array(z.strictObject({ located: z.boolean() })).optional(),
      }),
    ),
  }),
);
export const FeedbackMarkupEditedMessage = message(
  "feedback.markupEdited",
  FeedbackIdPayloadSchema,
);

// Workspace to widget
export const MarkupEditStartMessage = message("markup.edit.start", FeedbackIdPayloadSchema);
/** Reattach one Group_Item; index 0 (the Primary_Item) uses `reattach.start`. */
export const ReattachItemStartMessage = message(
  "reattach.item.start",
  z.strictObject({ feedbackId: FeedbackIdSchema, itemIndex: z.number().int().min(1) }),
);

/** Every Bridge message, discriminated on `type` (Req 26.1). */
export const BridgeMessageSchema = z.discriminatedUnion("type", [
  HandshakeRequestMessage,
  HandshakeAckMessage,
  PageChangedMessage,
  FeedbackStateMessage,
  PinActivatedMessage,
  ReviewModeChangedMessage,
  FeedbackCreatedMessage,
  FeedbackReattachedMessage,
  TokenRequestMessage,
  ReviewModeSetMessage,
  ThreadSelectMessage,
  ReattachStartMessage,
  FeedbackRefreshMessage,
  TokenUpdateMessage,
  ScrollToMessage,
  ScrollAppliedMessage,
  CapabilitiesMessage,
  FeedbackMarkupStateMessage,
  FeedbackMarkupEditedMessage,
  MarkupEditStartMessage,
  ReattachItemStartMessage,
]);

export type BridgeMessage = z.infer<typeof BridgeMessageSchema>;
export type BridgeMessageType = BridgeMessage["type"];
export type BridgeMessageOf<T extends BridgeMessageType> = Extract<BridgeMessage, { type: T }>;
export type BridgePayload<T extends BridgeMessageType> = BridgeMessageOf<T>["payload"];

/** All Bridge message `type` values. */
export const BRIDGE_MESSAGE_TYPES = BridgeMessageSchema.options.map(
  (option) => option.shape.type.value,
) as readonly BridgeMessageType[];

/** Bridge message types added by annotation-tools. An mvp peer knows none of them. */
export const MARKUP_BRIDGE_MESSAGE_TYPES = [
  "capabilities",
  "feedback.markupState",
  "feedback.markupEdited",
  "markup.edit.start",
  "reattach.item.start",
] as const satisfies readonly BridgeMessageType[];

export type MarkupBridgeMessageType = (typeof MARKUP_BRIDGE_MESSAGE_TYPES)[number];

/** Whether `type` is one of the annotation-tools message types. */
export function isMarkupBridgeMessageType(type: string): type is MarkupBridgeMessageType {
  return (MARKUP_BRIDGE_MESSAGE_TYPES as readonly string[]).includes(type);
}

export type BridgeErrorReason = "invalid_message" | "unsupported_version";

export interface BridgeError {
  readonly type: "InvalidBridgeMessage";
  readonly reason: BridgeErrorReason;
  /**
   * The `type` field of the rejected data when it is a string, for the development-only warning
   * (Req 26.6); otherwise `null`.
   */
  readonly messageType: string | null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validates `event.data` of a `message` event (Req 26.6, 26.7). The origin and source checks of
 * Req 26.5 happen before this call. A message with a different protocol version is rejected with
 * `unsupported_version` before its payload is checked, since another version may use other
 * payloads.
 */
export function parseBridgeMessage(data: unknown): Result<BridgeMessage, BridgeError> {
  const messageType = isPlainObject(data) && typeof data.type === "string" ? data.type : null;
  const fail = (reason: BridgeErrorReason): Result<BridgeMessage, BridgeError> => ({
    ok: false,
    error: { type: "InvalidBridgeMessage", reason, messageType },
  });

  if (!isPlainObject(data) || data.ns !== BRIDGE_NAMESPACE) return fail("invalid_message");
  if (typeof data.v !== "number" || !Number.isInteger(data.v)) return fail("invalid_message");
  if (data.v !== BRIDGE_PROTOCOL_VERSION) return fail("unsupported_version");

  const parsed = BridgeMessageSchema.safeParse(data);
  return parsed.success ? { ok: true, value: parsed.data } : fail("invalid_message");
}

/** Builds a Bridge message with the current protocol version. */
export function createBridgeMessage<T extends BridgeMessageType>(
  type: T,
  payload: BridgePayload<T>,
): BridgeMessageOf<T> {
  return { ns: BRIDGE_NAMESPACE, v: BRIDGE_PROTOCOL_VERSION, type, payload } as BridgeMessageOf<T>;
}
