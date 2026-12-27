// Feature: pinpoint-mvp, Property 45: Bridge messages round trip
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { BRIDGE_MESSAGE_TYPES, BridgeMessageSchema, parseBridgeMessage } from "../src/index";
import { bridgeMessageArb, bridgeMessageOfTypeArb } from "./arbitraries/bridge";

describe("Property 45: Bridge messages round trip", () => {
  /** **Validates: Requirements 26.1** */
  it("parseBridgeMessage(structuredClone(msg)) succeeds with a value equal to msg", () => {
    fc.assert(
      fc.property(bridgeMessageArb, (msg) => {
        const parsed = parseBridgeMessage(structuredClone(msg));
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;
        expect(parsed.value).toEqual(msg);
        expect(Object.keys(parsed.value.payload).sort()).toEqual(Object.keys(msg.payload).sort());
      }),
      { numRuns: 500 },
    );
  });

  /** **Validates: Requirements 26.1** */
  it("every message type round trips through structuredClone and JSON", () => {
    for (const type of BRIDGE_MESSAGE_TYPES) {
      fc.assert(
        fc.property(bridgeMessageOfTypeArb(type), (msg) => {
          const viaClone = parseBridgeMessage(structuredClone(msg));
          const viaJson = parseBridgeMessage(JSON.parse(JSON.stringify(msg)));
          expect(viaClone).toEqual({ ok: true, value: msg });
          expect(viaJson).toEqual({ ok: true, value: msg });
        }),
        { numRuns: 100 },
      );
    }
  });

  /** **Validates: Requirements 26.1** */
  it("the type discriminator of every message schema is unique", () => {
    const types = BridgeMessageSchema.options.map((option) => option.shape.type.value);
    expect(types).toHaveLength(16);
    expect(new Set(types).size).toBe(types.length);
    expect([...BRIDGE_MESSAGE_TYPES].sort()).toEqual([...types].sort());
  });
});
