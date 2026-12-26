// Unit tests for the sign-in popup message schema (Req 8.8, 8.10).
import { describe, expect, it } from "vitest";
import { WIDGET_TOKEN_MESSAGE_TYPE, parseWidgetTokenMessage, widgetAuthUrl } from "../src/index";

const message = {
  type: WIDGET_TOKEN_MESSAGE_TYPE,
  projectId: "11111111-1111-4111-8111-111111111111",
  reviewToken: "a.b.c",
  expiresAt: "2026-01-01T01:00:00.000Z",
};

describe("parseWidgetTokenMessage", () => {
  it("accepts a well-formed token message", () => {
    expect(parseWidgetTokenMessage(message)).toEqual({ ok: true, value: message });
  });

  it.each([
    ["another type", { ...message, type: "pinpoint.other" }],
    ["an unknown key", { ...message, extra: 1 }],
    ["an empty token", { ...message, reviewToken: "" }],
    ["a non-UUID project", { ...message, projectId: "p1" }],
    ["a string", "pinpoint.token"],
  ])("rejects %s", (_label, data) => {
    expect(parseWidgetTokenMessage(data).ok).toBe(false);
  });
});

describe("widgetAuthUrl", () => {
  it("builds the popup URL with encoded query parameters", () => {
    expect(widgetAuthUrl("https://app.example.test", "p1", "http://localhost:5173")).toBe(
      "https://app.example.test/widget-auth?projectId=p1&origin=http%3A%2F%2Flocalhost%3A5173",
    );
  });
});
