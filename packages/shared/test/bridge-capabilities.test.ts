import { describe, expect, it } from "vitest";
import {
  BRIDGE_MESSAGE_TYPES,
  MARKUP_BRIDGE_MESSAGE_TYPES,
  MARKUP_CAPABILITY_VERSION,
  createBridgeMessage,
  createCapabilityGate,
  isMarkupBridgeMessageType,
  parseBridgeMessage,
  type BridgeMessage,
} from "../src/index";

const feedbackId = "3f0c1c9e-6a43-4f5b-9a1e-2b7d5c8e9f10";

const samples: BridgeMessage[] = [
  createBridgeMessage("capabilities", { markup: MARKUP_CAPABILITY_VERSION }),
  createBridgeMessage("feedback.markupState", { items: [] }),
  createBridgeMessage("feedback.markupState", {
    items: [
      { id: feedbackId, moved: true },
      { id: feedbackId, moved: false, groupItems: [{ located: true }, { located: false }] },
    ],
  }),
  createBridgeMessage("feedback.markupEdited", { feedbackId }),
  createBridgeMessage("markup.edit.start", { feedbackId }),
  createBridgeMessage("reattach.item.start", { feedbackId, itemIndex: 1 }),
];

function reasonOf(data: unknown) {
  const result = parseBridgeMessage(data);
  return result.ok ? null : result.error.reason;
}

describe("annotation-tools Bridge messages", () => {
  it("lists the new types, all part of BridgeMessageSchema", () => {
    expect([...MARKUP_BRIDGE_MESSAGE_TYPES].sort()).toEqual(
      [
        "capabilities",
        "feedback.markupEdited",
        "feedback.markupState",
        "markup.edit.start",
        "reattach.item.start",
      ].sort(),
    );
    for (const type of MARKUP_BRIDGE_MESSAGE_TYPES) expect(BRIDGE_MESSAGE_TYPES).toContain(type);
    expect(BRIDGE_MESSAGE_TYPES.filter(isMarkupBridgeMessageType)).toHaveLength(5);
    expect(isMarkupBridgeMessageType("thread.select")).toBe(false);
  });

  it.each(samples.map((m) => [m.type, m] as const))("accepts a valid %s message", (_, msg) => {
    expect(parseBridgeMessage(structuredClone(msg))).toEqual({ ok: true, value: msg });
  });

  it("rejects invalid payloads of the new types", () => {
    const caps = createBridgeMessage("capabilities", { markup: 1 });
    expect(reasonOf({ ...caps, payload: {} })).toBe("invalid_message");
    expect(reasonOf({ ...caps, payload: { markup: 0 } })).toBe("invalid_message");
    expect(reasonOf({ ...caps, payload: { markup: 1.5 } })).toBe("invalid_message");
    expect(reasonOf({ ...caps, payload: { markup: 1, extra: true } })).toBe("invalid_message");

    const item = createBridgeMessage("reattach.item.start", { feedbackId, itemIndex: 2 });
    // Index 0 is the Primary_Item, which uses reattach.start.
    expect(reasonOf({ ...item, payload: { feedbackId, itemIndex: 0 } })).toBe("invalid_message");
    expect(reasonOf({ ...item, payload: { feedbackId, itemIndex: 1.5 } })).toBe("invalid_message");
    expect(reasonOf({ ...item, payload: { feedbackId } })).toBe("invalid_message");

    const state = (entry: unknown) =>
      reasonOf({
        ...createBridgeMessage("feedback.markupState", { items: [] }),
        payload: { items: [entry] },
      });
    expect(state({ id: feedbackId })).toBe("invalid_message");
    expect(state({ id: "nope", moved: true })).toBe("invalid_message");
    expect(state({ id: feedbackId, moved: true, extra: 1 })).toBe("invalid_message");
    expect(state({ id: feedbackId, moved: true, groupItems: [{}] })).toBe("invalid_message");

    expect(
      reasonOf({ ...createBridgeMessage("markup.edit.start", { feedbackId }), payload: {} }),
    ).toBe("invalid_message");
  });

  it("leaves the mvp payloads strict, so new fields on old types still fail", () => {
    const state = createBridgeMessage("feedback.state", {
      items: [{ id: feedbackId, pinNumber: 1, located: true }],
    });
    expect(
      reasonOf({
        ...state,
        payload: { items: [{ id: feedbackId, pinNumber: 1, located: true, moved: true }] },
      }),
    ).toBe("invalid_message");
  });
});

describe("createCapabilityGate", () => {
  const caps = createBridgeMessage("capabilities", { markup: MARKUP_CAPABILITY_VERSION });
  const legacyTypes = BRIDGE_MESSAGE_TYPES.filter((t) => !isMarkupBridgeMessageType(t));
  const gatedTypes = MARKUP_BRIDGE_MESSAGE_TYPES.filter((t) => t !== "capabilities");

  it("allows mvp types and capabilities before the peer's capabilities, and nothing else", () => {
    const gate = createCapabilityGate();
    expect(gate.hasPeerCapabilities()).toBe(false);
    expect(gate.peerCapabilities()).toBeNull();
    for (const type of legacyTypes) expect(gate.canSend(type)).toBe(true);
    expect(gate.canSend("capabilities")).toBe(true);
    for (const type of gatedTypes) expect(gate.canSend(type)).toBe(false);
  });

  it("ignores other incoming messages, including other new types", () => {
    const gate = createCapabilityGate();
    gate.receive(createBridgeMessage("thread.select", { feedbackId }));
    gate.receive(createBridgeMessage("markup.edit.start", { feedbackId }));
    expect(gate.hasPeerCapabilities()).toBe(false);
    for (const type of gatedTypes) expect(gate.canSend(type)).toBe(false);
  });

  it("allows every type after the peer's capabilities and records its payload", () => {
    const gate = createCapabilityGate();
    gate.receive(caps);
    expect(gate.hasPeerCapabilities()).toBe(true);
    expect(gate.peerCapabilities()).toEqual({ markup: MARKUP_CAPABILITY_VERSION });
    for (const type of BRIDGE_MESSAGE_TYPES) expect(gate.canSend(type)).toBe(true);
  });

  it("closes again after reset, for a new handshake", () => {
    const gate = createCapabilityGate();
    gate.receive(caps);
    gate.reset();
    expect(gate.hasPeerCapabilities()).toBe(false);
    expect(gate.peerCapabilities()).toBeNull();
    for (const type of gatedTypes) expect(gate.canSend(type)).toBe(false);
    expect(gate.canSend("capabilities")).toBe(true);
  });

  it("keeps separate state per gate", () => {
    const a = createCapabilityGate();
    const b = createCapabilityGate();
    a.receive(caps);
    expect(a.canSend("markup.edit.start")).toBe(true);
    expect(b.canSend("markup.edit.start")).toBe(false);
  });
});
