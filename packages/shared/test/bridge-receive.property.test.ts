// Feature: pinpoint-mvp, Property 15: Cross-window messages are accepted only from the expected sender
// **Validates: Requirements 8.10, 26.5, 26.6, 26.7**
//
// The Bridge half of Property 15. `receiveBridgeMessage` checks, in order, the origin, the source
// window, the message schema (namespace, integer `v`) and the protocol version, then the payload
// schema. The widget token listener half runs through `createWidgetAuth` in
// apps/widget/test/auth-popup.property.test.ts.
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  BRIDGE_NAMESPACE,
  BRIDGE_PROTOCOL_VERSION,
  BridgeMessageSchema,
  bridgeWarningText,
  receiveBridgeMessage,
  type BridgeDiscardReason,
  type BridgeReceiveOptions,
} from "../src/index";
import { bridgeMessageArb } from "./arbitraries/bridge";

const RUNS = { numRuns: 300 };

const EXPECTED_ORIGIN = "https://app.example.test";

/** Distinct window stand-ins; identity is all the filter compares. */
const panelWindow = { name: "panel" };
const otherWindow = { name: "other" };
const sourceArb = fc.constantFrom<unknown>(panelWindow, otherWindow, null, undefined, {
  name: "panel",
});

const originArb: fc.Arbitrary<string> = fc.oneof(
  { weight: 4, arbitrary: fc.constant(EXPECTED_ORIGIN) },
  {
    weight: 2,
    arbitrary: fc.constantFrom(
      "",
      "null",
      "http://app.example.test",
      "https://app.example.test:8443",
      "https://app.example.test.evil.test",
      "https://APP.example.test",
      `${EXPECTED_ORIGIN}/`,
    ),
  },
  { weight: 1, arbitrary: fc.webUrl().map((u) => new URL(u).origin) },
  { weight: 1, arbitrary: fc.string() },
);

/** Expected-origin option: a single origin (possibly a never-valid one) or a predicate. */
const expectedOriginArb: fc.Arbitrary<BridgeReceiveOptions["expectedOrigin"]> = fc.oneof(
  { weight: 4, arbitrary: fc.constant(EXPECTED_ORIGIN) },
  { weight: 1, arbitrary: fc.constantFrom("", "null") },
  {
    weight: 2,
    arbitrary: fc
      .uniqueArray(originArb, { maxLength: 4 })
      .map((allowed) => (origin: string) => allowed.includes(origin)),
  },
);

const otherVersionArb = fc.integer().filter((v) => v !== BRIDGE_PROTOCOL_VERSION);

/** Valid messages, near misses of each schema check, and arbitrary values. */
const dataArb: fc.Arbitrary<unknown> = fc.oneof(
  { weight: 4, arbitrary: bridgeMessageArb },
  {
    weight: 2,
    arbitrary: fc.tuple(bridgeMessageArb, otherVersionArb).map(([m, v]) => ({ ...m, v })),
  },
  {
    weight: 1,
    arbitrary: fc
      .tuple(bridgeMessageArb, fc.oneof(fc.double(), fc.string(), fc.constant(null)))
      .map(([m, v]) => ({ ...m, v })),
  },
  {
    weight: 1,
    arbitrary: fc
      .tuple(
        bridgeMessageArb,
        fc.string().filter((ns) => ns !== BRIDGE_NAMESPACE),
      )
      .map(([m, ns]) => ({ ...m, ns })),
  },
  {
    weight: 1,
    arbitrary: fc.tuple(bridgeMessageArb, fc.string()).map(([m, type]) => ({ ...m, type })),
  },
  {
    weight: 1,
    arbitrary: fc.tuple(bridgeMessageArb, fc.anything()).map(([m, payload]) => ({ ...m, payload })),
  },
  {
    weight: 1,
    arbitrary: fc.tuple(bridgeMessageArb, fc.integer()).map(([m, type]) => ({ ...m, type })),
  },
  { weight: 1, arbitrary: bridgeMessageArb.map((m) => JSON.stringify(m)) },
  { weight: 1, arbitrary: fc.anything() },
);

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Independent model of the check order: origin, source, envelope schema, version, payload. */
function modelReason(
  event: { origin: string; source: unknown; data: unknown },
  expectedOrigin: BridgeReceiveOptions["expectedOrigin"],
  expectedSource: unknown,
): BridgeDiscardReason | null {
  const originOk =
    event.origin !== "" &&
    event.origin !== "null" &&
    (typeof expectedOrigin === "function"
      ? expectedOrigin(event.origin)
      : event.origin === expectedOrigin);
  if (!originOk) return "unexpected_origin";
  if (expectedSource === null || expectedSource === undefined || event.source !== expectedSource) {
    return "unexpected_source";
  }
  const d = event.data;
  if (!isPlainObject(d) || d.ns !== BRIDGE_NAMESPACE) return "invalid_message";
  if (typeof d.v !== "number" || !Number.isInteger(d.v)) return "invalid_message";
  if (d.v !== BRIDGE_PROTOCOL_VERSION) return "unsupported_version";
  return BridgeMessageSchema.safeParse(d).success ? null : "invalid_message";
}

describe("Property 15: Cross-window messages are accepted only from the expected sender", () => {
  it("accepts a message iff origin, source, schema and version all pass; otherwise gives the first failing reason", () => {
    fc.assert(
      fc.property(
        originArb,
        sourceArb,
        dataArb,
        expectedOriginArb,
        fc.constantFrom<unknown>(panelWindow, otherWindow, null, undefined),
        (origin, source, data, expectedOrigin, expectedSource) => {
          const event = { origin, source, data };
          const warnings: string[] = [];
          const result = receiveBridgeMessage(event, {
            expectedOrigin,
            expectedSource,
            warn: (m) => warnings.push(m),
          });
          const reason = modelReason(event, expectedOrigin, expectedSource);

          if (reason === null) {
            expect(result).toEqual({ ok: true, value: BridgeMessageSchema.parse(data) });
            expect(warnings).toEqual([]);
          } else {
            expect(result.ok).toBe(false);
            if (result.ok) return;
            expect(result.error.reason).toBe(reason);
            const senderOk = reason !== "unexpected_origin" && reason !== "unexpected_source";
            const typeField =
              isPlainObject(data) && typeof data.type === "string" ? data.type : null;
            expect(result.error.messageType).toBe(senderOk ? typeField : null);
            // Only a schema failure from the expected sender is reported, and it names the type.
            expect(warnings).toEqual(
              reason === "invalid_message" ? [bridgeWarningText(typeField)] : [],
            );
            if (reason === "invalid_message" && typeField !== null) {
              expect(warnings[0]).toContain(`"${typeField}"`);
            }
          }
        },
      ),
      RUNS,
    );
  });

  it("never accepts a valid message unless both sender checks pass", () => {
    fc.assert(
      fc.property(
        bridgeMessageArb,
        originArb,
        sourceArb,
        fc.constantFrom<unknown>(panelWindow, null, undefined),
        (msg, origin, source, expectedSource) => {
          const result = receiveBridgeMessage(
            { origin, source, data: msg },
            { expectedOrigin: EXPECTED_ORIGIN, expectedSource },
          );
          const accepted =
            origin === EXPECTED_ORIGIN && expectedSource === panelWindow && source === panelWindow;
          expect(result.ok).toBe(accepted);
          if (result.ok) expect(result.value).toEqual(msg);
        },
      ),
      RUNS,
    );
  });

  it("rejects any other protocol version as unsupported_version, without a warning", () => {
    fc.assert(
      fc.property(bridgeMessageArb, otherVersionArb, (msg, v) => {
        const warnings: string[] = [];
        const result = receiveBridgeMessage(
          { origin: EXPECTED_ORIGIN, source: panelWindow, data: { ...msg, v } },
          {
            expectedOrigin: EXPECTED_ORIGIN,
            expectedSource: panelWindow,
            warn: (m) => warnings.push(m),
          },
        );
        expect(result).toEqual({
          ok: false,
          error: { reason: "unsupported_version", messageType: msg.type },
        });
        expect(warnings).toEqual([]);
      }),
      RUNS,
    );
  });

  it("rejects the empty and opaque origins even when they are the expected origin or the predicate allows them", () => {
    fc.assert(
      fc.property(fc.constantFrom("", "null"), bridgeMessageArb, (origin, msg) => {
        for (const expectedOrigin of [origin, () => true]) {
          const result = receiveBridgeMessage(
            { origin, source: panelWindow, data: msg },
            { expectedOrigin, expectedSource: panelWindow },
          );
          expect(result).toEqual({
            ok: false,
            error: { reason: "unexpected_origin", messageType: null },
          });
        }
      }),
      { numRuns: 100 },
    );
  });
});
