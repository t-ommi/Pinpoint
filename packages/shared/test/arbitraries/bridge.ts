// fast-check generators for valid Bridge messages of every type (Property 45).
import * as fc from "fast-check";
import {
  createBridgeMessage,
  MAX_BRIDGE_SCROLL_OFFSET,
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
};

/** A valid Bridge message of the given type. */
export const bridgeMessageOfTypeArb = <T extends BridgeMessageType>(
  type: T,
): fc.Arbitrary<BridgeMessage> =>
  payloadArbs[type].map((payload) => createBridgeMessage(type, payload) as BridgeMessage);

/** A valid Bridge message of any type, each type equally likely. */
export const bridgeMessageArb: fc.Arbitrary<BridgeMessage> = fc.oneof(
  ...(Object.keys(payloadArbs) as BridgeMessageType[]).map(bridgeMessageOfTypeArb),
);
