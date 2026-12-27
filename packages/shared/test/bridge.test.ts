import { describe, expect, it } from "vitest";
import {
  BRIDGE_MESSAGE_TYPES,
  BRIDGE_PROTOCOL_VERSION,
  createBridgeMessage,
  parseBridgeMessage,
  type BridgeMessage,
} from "../src/index";

const feedbackId = "3f0c1c9e-6a43-4f5b-9a1e-2b7d5c8e9f10";
const token = { reviewToken: "header.payload.sig", expiresAt: "2026-01-01T10:00:00.000Z" };

const samples: BridgeMessage[] = [
  createBridgeMessage("handshake.request", { pageUrl: "https://example.com/a?b=1" }),
  createBridgeMessage("handshake.ack", token),
  createBridgeMessage("page.changed", { canonicalUrl: "https://example.com/a" }),
  createBridgeMessage("feedback.state", {
    items: [{ id: feedbackId, pinNumber: 1, located: false }],
  }),
  createBridgeMessage("pin.activated", { feedbackId }),
  createBridgeMessage("reviewMode.changed", { on: true }),
  createBridgeMessage("reviewMode.changed", { on: false, reattachFeedbackId: feedbackId }),
  createBridgeMessage("feedback.created", { feedbackId }),
  createBridgeMessage("feedback.reattached", { feedbackId }),
  createBridgeMessage("token.request", {}),
  createBridgeMessage("reviewMode.set", { on: true }),
  createBridgeMessage("thread.select", { feedbackId }),
  createBridgeMessage("reattach.start", { feedbackId }),
  createBridgeMessage("feedback.refresh", {}),
  createBridgeMessage("token.update", token),
  createBridgeMessage("scroll.to", { feedbackId, scrollX: 0, scrollY: 10_000_000 }),
  createBridgeMessage("scroll.applied", { feedbackId }),
];

function errorOf(data: unknown) {
  const result = parseBridgeMessage(data);
  if (result.ok) throw new Error("expected parseBridgeMessage to fail");
  return result.error;
}

describe("Bridge messages", () => {
  it("uses protocol version 1 and unique type discriminators", () => {
    expect(BRIDGE_PROTOCOL_VERSION).toBe(1);
    expect(BRIDGE_MESSAGE_TYPES).toHaveLength(16);
    expect(new Set(BRIDGE_MESSAGE_TYPES).size).toBe(BRIDGE_MESSAGE_TYPES.length);
  });

  it.each(samples.map((m) => [m.type, m] as const))("accepts a valid %s message", (_, msg) => {
    expect(parseBridgeMessage(structuredClone(msg))).toEqual({ ok: true, value: msg });
  });

  it("rejects non-objects and foreign namespaces", () => {
    expect(errorOf(null)).toMatchObject({ reason: "invalid_message", messageType: null });
    expect(errorOf("pinpoint")).toMatchObject({ reason: "invalid_message", messageType: null });
    expect(errorOf({ ...samples[0], ns: "other" })).toMatchObject({
      reason: "invalid_message",
      messageType: "handshake.request",
    });
  });

  it("rejects a different protocol version", () => {
    expect(errorOf({ ...samples[0], v: 2 })).toMatchObject({
      reason: "unsupported_version",
      messageType: "handshake.request",
    });
    expect(errorOf({ ...samples[0], v: "1" }).reason).toBe("invalid_message");
    expect(errorOf({ ...samples[0], v: 1.5 }).reason).toBe("invalid_message");
  });

  it("rejects unknown types, unknown keys and invalid payloads", () => {
    const base = createBridgeMessage("thread.select", { feedbackId });
    expect(errorOf({ ...base, type: "nope" })).toMatchObject({
      reason: "invalid_message",
      messageType: "nope",
    });
    expect(errorOf({ ...base, extra: 1 }).reason).toBe("invalid_message");
    expect(errorOf({ ...base, payload: { feedbackId, extra: 1 } }).reason).toBe("invalid_message");
    expect(errorOf({ ...base, payload: { feedbackId: "not-a-uuid" } }).reason).toBe(
      "invalid_message",
    );
    expect(errorOf({ ...base, payload: {} }).reason).toBe("invalid_message");
    expect(errorOf({ ...base, type: 5 }).messageType).toBeNull();
  });

  it("checks payloads against the schema of the declared type", () => {
    // A thread.select payload under token.update must fail.
    expect(errorOf({ ...samples[14], payload: { feedbackId } }).reason).toBe("invalid_message");
    expect(
      errorOf(createBridgeMessage("token.update", { ...token, expiresAt: "tomorrow" })).reason,
    ).toBe("invalid_message");
    expect(
      errorOf(
        createBridgeMessage("feedback.state", {
          items: [{ id: feedbackId, pinNumber: 0, located: true }],
        }),
      ).reason,
    ).toBe("invalid_message");
  });

  it("rejects scroll.to offsets that are not integers from 0 to 10,000,000 (Req 4.16)", () => {
    const scroll = (scrollX: unknown, scrollY: unknown = 0) => ({
      ...createBridgeMessage("scroll.to", { feedbackId, scrollX: 0, scrollY: 0 }),
      payload: { feedbackId, scrollX, scrollY },
    });
    for (const bad of [-1, 10_000_001, 1.5, "10", null, Number.NaN]) {
      expect(errorOf(scroll(bad)).reason).toBe("invalid_message");
      expect(errorOf(scroll(0, bad)).reason).toBe("invalid_message");
    }
    expect(errorOf({ ...scroll(0), payload: { feedbackId, scrollX: 0 } }).reason).toBe(
      "invalid_message",
    );
    expect(errorOf({ ...samples[16], payload: { feedbackId: "nope" } }).reason).toBe(
      "invalid_message",
    );
  });
});
