// Unit tests for the shared Bridge receive filter (Req 26.5 to 26.7). Property 15 is task 14.12.
import { describe, expect, it, vi } from "vitest";
import {
  bridgeWarningText,
  createBridgeMessage,
  receiveBridgeMessage,
  type BridgeEventLike,
} from "../src";

const APP = "https://app.example.test";
const parent = { name: "parent" };
const valid = createBridgeMessage("handshake.request", { pageUrl: "https://site.test/" });

const event = (over: Partial<BridgeEventLike> = {}): BridgeEventLike => ({
  origin: APP,
  source: parent,
  data: valid,
  ...over,
});

describe("receiveBridgeMessage", () => {
  it("accepts a valid message from the expected origin and source", () => {
    expect(receiveBridgeMessage(event(), { expectedOrigin: APP, expectedSource: parent })).toEqual({
      ok: true,
      value: valid,
    });
  });

  it("accepts an origin through a predicate", () => {
    const result = receiveBridgeMessage(event(), {
      expectedOrigin: (o) => o === APP,
      expectedSource: parent,
    });
    expect(result.ok).toBe(true);
  });

  it("discards a wrong origin or source silently", () => {
    const warn = vi.fn();
    const opts = { expectedOrigin: APP, expectedSource: parent, warn };
    expect(receiveBridgeMessage(event({ origin: "https://evil.test" }), opts)).toMatchObject({
      ok: false,
      error: { reason: "unexpected_origin" },
    });
    expect(receiveBridgeMessage(event({ source: {} }), opts)).toMatchObject({
      ok: false,
      error: { reason: "unexpected_source" },
    });
    expect(receiveBridgeMessage(event({ origin: "null" }), opts).ok).toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });

  it("accepts nothing when the expected source is missing", () => {
    const result = receiveBridgeMessage(event({ source: null }), {
      expectedOrigin: APP,
      expectedSource: null,
    });
    expect(result).toMatchObject({ ok: false, error: { reason: "unexpected_source" } });
  });

  it("warns with the message type on a schema failure", () => {
    const warn = vi.fn();
    const data = { ...valid, payload: { pageUrl: "" } };
    const result = receiveBridgeMessage(event({ data }), {
      expectedOrigin: APP,
      expectedSource: parent,
      warn,
    });
    expect(result).toMatchObject({
      ok: false,
      error: { reason: "invalid_message", messageType: "handshake.request" },
    });
    expect(warn).toHaveBeenCalledExactlyOnceWith(bridgeWarningText("handshake.request"));
  });

  it("discards another protocol version without a warning", () => {
    const warn = vi.fn();
    const result = receiveBridgeMessage(event({ data: { ...valid, v: 2 } }), {
      expectedOrigin: APP,
      expectedSource: parent,
      warn,
    });
    expect(result).toMatchObject({ ok: false, error: { reason: "unsupported_version" } });
    expect(warn).not.toHaveBeenCalled();
  });
});
