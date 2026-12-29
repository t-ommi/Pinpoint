// fast-check generators for valid Bridge messages of every type (Property 45).
import * as fc from "fast-check";
import {
  MARKUP_BRIDGE_MESSAGE_TYPES,
  MARKUP_CAPABILITY_VERSION,
  createBridgeMessage,
  MAX_BRIDGE_SCROLL_OFFSET,
  isMarkupBridgeMessageType,
  type BridgeMessage,
  type BridgeMessageType,
  type BridgePayload,
} from "../../src/index";
import { pageUrlArb } from "./url";

/** RFC 9562 UUIDs (versions 1 to 5), as accepted by `z.uuid()`. */
const feedbackIdArb = fc.uuid();

const feedbackIdPayloadArb = fc.record({ feedbackId: feedbackIdArb });

/** ISO 8601 timestamps with four-digit years, in UTC (`Z`) or with a numeric offset. */
const expiresAtArb: fc.Arbitrary<string> = fc
  .tuple(
    fc.date({
      min: new Date("1970-01-01T00:00:00.000Z"),
      max: new Date("9999-12-31T23:59:59.999Z"),
      noInvalidDate: true,
    }),
    fc.option(
      fc.tuple(
        fc.constantFrom("+", "-"),
        fc.integer({ min: 0, max: 23 }),
        fc.integer({ min: 0, max: 59 }),
      ),
    ),
  )
  .map(([date, offset]) => {
    const iso = date.toISOString();
    if (offset === null) return iso;
    const [sign, h, m] = offset;
    return `${iso.slice(0, -1)}${sign}${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  });

const tokenPayloadArb = fc.record({
  reviewToken: fc.oneof(
    fc.string({ minLength: 1, maxLength: 64 }),
    fc.string({ minLength: 1, maxLength: 512, unit: "binary" }),
    fc.string({ minLength: 4000, maxLength: 4096 }),
  ),
  expiresAt: expiresAtArb,
});

const emptyPayloadArb = fc.constant({});

/** Scroll offsets across the accepted range, biased towards its bounds. */
const scrollOffsetArb = fc.oneof(
  fc.constantFrom(0, MAX_BRIDGE_SCROLL_OFFSET),
  fc.integer({ min: 0, max: 10_000 }),
  fc.integer({ min: 0, max: MAX_BRIDGE_SCROLL_OFFSET }),
);

const payloadArbs: { [T in BridgeMessageType]: fc.Arbitrary<BridgePayload<T>> } = {
  "handshake.request": fc.record({ pageUrl: pageUrlArb }),
  "page.changed": fc.record({ canonicalUrl: pageUrlArb }),
  "feedback.state": fc.record({
    items: fc.array(
      fc.record({
        id: feedbackIdArb,
        pinNumber: fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }),
        located: fc.boolean(),
      }),
      { maxLength: 8 },
    ),
  }),
  "pin.activated": feedbackIdPayloadArb,
  "reviewMode.changed": fc.record(
    { on: fc.boolean(), reattachFeedbackId: feedbackIdArb },
    { requiredKeys: ["on"] },
  ),
  "feedback.created": feedbackIdPayloadArb,
  "feedback.reattached": feedbackIdPayloadArb,
  "token.request": emptyPayloadArb,
  "handshake.ack": tokenPayloadArb,
  "reviewMode.set": fc.record({ on: fc.boolean() }),
  "thread.select": feedbackIdPayloadArb,
  "reattach.start": feedbackIdPayloadArb,
  "feedback.refresh": emptyPayloadArb,
  "token.update": tokenPayloadArb,
  "scroll.to": fc.record({
    feedbackId: feedbackIdArb,
    scrollX: scrollOffsetArb,
    scrollY: scrollOffsetArb,
  }),
  "scroll.applied": feedbackIdPayloadArb,
  // annotation-tools
  capabilities: fc.record({
    markup: fc.oneof(
      { weight: 4, arbitrary: fc.constant(MARKUP_CAPABILITY_VERSION) },
      { weight: 1, arbitrary: fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }) },
    ),
  }),
  "feedback.markupState": fc.record({
    items: fc.array(
      fc.record(
        {
          id: feedbackIdArb,
          moved: fc.boolean(),
          groupItems: fc.array(fc.record({ located: fc.boolean() }), { maxLength: 8 }),
        },
        { requiredKeys: ["id", "moved"] },
      ),
      { maxLength: 8 },
    ),
  }),
  "feedback.markupEdited": feedbackIdPayloadArb,
  "markup.edit.start": feedbackIdPayloadArb,
  "reattach.item.start": fc.record({
    feedbackId: feedbackIdArb,
    itemIndex: fc.oneof(
      fc.integer({ min: 1, max: 32 }),
      fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }),
    ),
  }),
};

/** A valid Bridge message of the given type. */
export const bridgeMessageOfTypeArb = <T extends BridgeMessageType>(
  type: T,
): fc.Arbitrary<BridgeMessage> =>
  payloadArbs[type].map((payload) => createBridgeMessage(type, payload) as BridgeMessage);

const allTypes = Object.keys(payloadArbs) as BridgeMessageType[];

/** A valid Bridge message of any type, each type equally likely. */
export const bridgeMessageArb: fc.Arbitrary<BridgeMessage> = fc.oneof(
  ...allTypes.map(bridgeMessageOfTypeArb),
);

/** A valid Bridge message of an mvp type, which an mvp peer understands. */
export const legacyBridgeMessageArb: fc.Arbitrary<BridgeMessage> = fc.oneof(
  ...allTypes.filter((t) => !isMarkupBridgeMessageType(t)).map(bridgeMessageOfTypeArb),
);

/** A valid Bridge message of one of the annotation-tools types. */
export const markupBridgeMessageArb: fc.Arbitrary<BridgeMessage> = fc.oneof(
  ...MARKUP_BRIDGE_MESSAGE_TYPES.map(bridgeMessageOfTypeArb),
);
