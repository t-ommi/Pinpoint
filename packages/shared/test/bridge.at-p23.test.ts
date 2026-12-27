// Feature: annotation-tools, Property 23: New Bridge messages are isolated
// **Validates: Requirements 9.3, 16.16, 19.7**
//
// Three parts, each over generated sequences of old (mvp) and new (annotation-tools) messages:
//   1. The new schemas round trip through structured clone and JSON.
//   2. An endpoint that sends through `createCapabilityGate` never sends a new type other than
//      `capabilities` to a peer whose `capabilities` it has not received.
//   3. An mvp receiver, modeled with the mvp message schemas only, handles every old message in
//      the sequence exactly as it would without the new ones, and discards each new one with the
//      development-only warning (mvp Req 26.6).
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  BRIDGE_NAMESPACE,
  BRIDGE_PROTOCOL_VERSION,
  BridgeMessageSchema,
  MARKUP_CAPABILITY_VERSION,
  bridgeWarningText,
  createBridgeMessage,
  createCapabilityGate,
  isMarkupBridgeMessageType,
  parseBridgeMessage,
  receiveBridgeMessage,
  type BridgeMessage,
} from "../src/index";
import { legacyBridgeMessageArb, markupBridgeMessageArb } from "./arbitraries/bridge";

const RUNS = { numRuns: 200 };

/** Old and new messages, equally likely, so `capabilities` shows up in most sequences. */
const mixedMessageArb: fc.Arbitrary<BridgeMessage> = fc.oneof(
  legacyBridgeMessageArb,
  markupBridgeMessageArb,
);
const mixedSequenceArb = fc.array(mixedMessageArb, { maxLength: 30 });

/** `postMessage` delivers a structured clone. */
const deliver = (message: BridgeMessage): unknown => structuredClone(message);

// The mvp message schemas: every option of BridgeMessageSchema except the annotation-tools ones.
const mvpOptions = BridgeMessageSchema.options.filter(
  (option) => !isMarkupBridgeMessageType(option.shape.type.value),
);
const MvpBridgeMessageSchema = z.discriminatedUnion(
  "type",
  mvpOptions as unknown as [(typeof mvpOptions)[number], ...(typeof mvpOptions)[number][]],
);

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * An mvp receiver after its origin and source checks: the mvp `parseBridgeMessage` order
 * (envelope, version, schema) over the mvp schemas, a handler that records each accepted
 * message, and the development warning for a schema failure.
 */
function createMvpReceiver() {
  const handled: unknown[] = [];
  const warnings: string[] = [];
  return {
    handled,
    warnings,
    receive(data: unknown) {
      const type = isPlainObject(data) && typeof data.type === "string" ? data.type : null;
      if (!isPlainObject(data) || data.ns !== BRIDGE_NAMESPACE) {
        warnings.push(bridgeWarningText(type));
        return;
      }
      if (typeof data.v !== "number" || !Number.isInteger(data.v)) {
        warnings.push(bridgeWarningText(type));
        return;
      }
      if (data.v !== BRIDGE_PROTOCOL_VERSION) return;
      const parsed = MvpBridgeMessageSchema.safeParse(data);
      if (!parsed.success) {
        warnings.push(bridgeWarningText(type));
        return;
      }
      handled.push(parsed.data);
    },
  };
}

type EndpointEvent =
  | { kind: "receive"; message: BridgeMessage }
  | { kind: "send"; message: BridgeMessage }
  | { kind: "reset" };

const endpointEventArb: fc.Arbitrary<EndpointEvent> = fc.oneof(
  {
    weight: 4,
    arbitrary: mixedMessageArb.map((message) => ({ kind: "receive" as const, message })),
  },
  { weight: 4, arbitrary: mixedMessageArb.map((message) => ({ kind: "send" as const, message })) },
  { weight: 1, arbitrary: fc.constant({ kind: "reset" as const }) },
);

describe("Property 23: New Bridge messages are isolated", () => {
  it("the new message schemas round trip through structured clone and JSON", () => {
    fc.assert(
      fc.property(fc.array(markupBridgeMessageArb, { minLength: 1, maxLength: 10 }), (seq) => {
        for (const msg of seq) {
          expect(isMarkupBridgeMessageType(msg.type)).toBe(true);
          expect(parseBridgeMessage(structuredClone(msg))).toEqual({ ok: true, value: msg });
          expect(parseBridgeMessage(JSON.parse(JSON.stringify(msg)))).toEqual({
            ok: true,
            value: msg,
          });
        }
      }),
      RUNS,
    );
  });

  it("a gated endpoint sends a new type other than capabilities only after the peer's capabilities", () => {
    fc.assert(
      fc.property(fc.array(endpointEventArb, { maxLength: 40 }), (events) => {
        const gate = createCapabilityGate();
        // Independent model: whether the peer's capabilities arrived since the last reset.
        let peerAnnounced = false;
        const posted: { message: BridgeMessage; peerAnnounced: boolean }[] = [];
        for (const event of events) {
          if (event.kind === "reset") {
            gate.reset();
            peerAnnounced = false;
          } else if (event.kind === "receive") {
            const received = parseBridgeMessage(deliver(event.message));
            expect(received.ok).toBe(true);
            if (!received.ok) return;
            gate.receive(received.value);
            if (received.value.type === "capabilities") peerAnnounced = true;
          } else {
            const { message } = event;
            const gated =
              isMarkupBridgeMessageType(message.type) && message.type !== "capabilities";
            const allowed = gate.canSend(message.type);
            // Old types and capabilities always go out; the other new types only after capabilities.
            expect(allowed).toBe(!gated || peerAnnounced);
            if (allowed) posted.push({ message, peerAnnounced });
          }
          expect(gate.hasPeerCapabilities()).toBe(peerAnnounced);
        }
        for (const { message, peerAnnounced: announced } of posted) {
          if (isMarkupBridgeMessageType(message.type) && message.type !== "capabilities") {
            expect(announced).toBe(true);
          }
        }
      }),
      RUNS,
    );
  });

  it("an mvp receiver handles the old messages of a mixed sequence exactly as without the new ones", () => {
    fc.assert(
      fc.property(mixedSequenceArb, (seq) => {
        const mixed = createMvpReceiver();
        for (const msg of seq) mixed.receive(deliver(msg));

        const oldOnly = seq.filter((m) => !isMarkupBridgeMessageType(m.type));
        const baseline = createMvpReceiver();
        for (const msg of oldOnly) baseline.receive(deliver(msg));

        expect(mixed.handled).toEqual(baseline.handled);
        expect(baseline.handled).toEqual(oldOnly);
        expect(baseline.warnings).toEqual([]);
        // Each new message is discarded with one warning that names its type.
        const newTypes = seq.filter((m) => isMarkupBridgeMessageType(m.type)).map((m) => m.type);
        expect(mixed.warnings).toEqual(newTypes.map((t) => bridgeWarningText(t)));

        // The current parser accepts every message, old ones unchanged.
        for (const msg of seq) {
          expect(parseBridgeMessage(deliver(msg))).toEqual({ ok: true, value: msg });
        }
      }),
      RUNS,
    );
  });

  it("a gated endpoint talking to an mvp peer delivers no new type except capabilities, and the peer still handles every old message", () => {
    const origin = "https://app.example.test";
    const endpointWindow = { name: "endpoint" };
    fc.assert(
      fc.property(
        fc.array(legacyBridgeMessageArb, { maxLength: 15 }),
        fc.array(mixedMessageArb, { maxLength: 30 }),
        (fromPeer, attempts) => {
          const gate = createCapabilityGate();
          const outgoing: BridgeMessage[] = [
            createBridgeMessage("capabilities", { markup: MARKUP_CAPABILITY_VERSION }),
          ];
          // The mvp peer sends only old types, accepted through the real receive filter.
          for (const msg of fromPeer) {
            const result = receiveBridgeMessage(
              { origin, source: endpointWindow, data: deliver(msg) },
              { expectedOrigin: origin, expectedSource: endpointWindow },
            );
            expect(result.ok).toBe(true);
            if (result.ok) gate.receive(result.value);
          }
          for (const msg of attempts) if (gate.canSend(msg.type)) outgoing.push(msg);

          expect(gate.hasPeerCapabilities()).toBe(false);
          for (const msg of outgoing) {
            expect(!isMarkupBridgeMessageType(msg.type) || msg.type === "capabilities").toBe(true);
          }

          const peer = createMvpReceiver();
          for (const msg of outgoing) peer.receive(deliver(msg));
          const oldSent = outgoing.filter((m) => !isMarkupBridgeMessageType(m.type));
          expect(peer.handled).toEqual(oldSent);
          const capabilitiesSent = outgoing.filter((m) => m.type === "capabilities").length;
          expect(peer.warnings).toEqual(
            Array.from({ length: capabilitiesSent }, () => bridgeWarningText("capabilities")),
          );
        },
      ),
      RUNS,
    );
  });
});
