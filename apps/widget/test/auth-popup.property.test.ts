// Feature: pinpoint-mvp, Property 15: Cross-window messages are accepted only from the expected sender
// **Validates: Requirements 8.10, 26.5, 26.6, 26.7**
//
// The widget token listener half of Property 15: during `signIn()`, a message event stores a
// Review_Token only when its origin is the API origin, its source is the opened popup, its data
// passes `WidgetTokenMessageSchema` and it names this Project. Otherwise the stored token, the
// signed-in state and the pending sign-in are unchanged.
import { MAX_REVIEW_TOKEN_LENGTH, WIDGET_TOKEN_MESSAGE_TYPE } from "@pinpoint/shared";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createWidgetAuth } from "../src/auth";
import { createBrowserStorage, tokenKey } from "../src/storage";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const API_ORIGIN = "https://app.example.test";
const KEY = tokenKey(PROJECT_ID);
const OLD_TOKEN = "old-token";

let popup: Window;
let otherPopup: Window;

/** A real Window object, so it can be a MessageEvent source. */
function frameWindow(): Window {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  return frame.contentWindow as Window;
}

beforeAll(() => {
  popup = frameWindow();
  otherPopup = frameWindow();
  vi.spyOn(window, "open").mockReturnValue(popup);
});

afterAll(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
  document.body.replaceChildren();
});

const originArb = fc.oneof(
  { weight: 4, arbitrary: fc.constant(API_ORIGIN) },
  {
    weight: 2,
    arbitrary: fc.constantFrom(
      "",
      "null",
      "http://app.example.test",
      "https://app.example.test:8443",
      `${API_ORIGIN}.evil.test`,
      `${API_ORIGIN}/`,
    ),
  },
  { weight: 1, arbitrary: fc.webUrl().map((u) => new URL(u).origin) },
);

type SourceKind = "popup" | "otherPopup" | "host" | "null";
const sourceKindArb = fc.oneof(
  { weight: 4, arbitrary: fc.constant<SourceKind>("popup") },
  { weight: 1, arbitrary: fc.constantFrom<SourceKind>("otherPopup", "host", "null") },
);
const sourceOf = (k: SourceKind): Window | null =>
  k === "popup" ? popup : k === "otherPopup" ? otherPopup : k === "host" ? window : null;

const validMessageArb = fc.record({
  type: fc.constant(WIDGET_TOKEN_MESSAGE_TYPE),
  projectId: fc.oneof({ weight: 3, arbitrary: fc.constant(PROJECT_ID) }, fc.uuid()),
  reviewToken: fc
    .string({ minLength: 1, maxLength: 64 })
    .filter((t) => t !== OLD_TOKEN && t.trim() !== ""),
  expiresAt: fc
    .date({ min: new Date("2000-01-01T00:00:00Z"), max: new Date("2100-01-01T00:00:00Z") })
    .filter((d) => !Number.isNaN(d.getTime()))
    .map((d) => d.toISOString()),
});

interface Valid {
  type: string;
  projectId: string;
  reviewToken: string;
  expiresAt: string;
}

/** Each case carries whether its data is a well-formed token message for this Project. */
const dataArb: fc.Arbitrary<{ data: unknown; ok: boolean }> = fc.oneof(
  {
    weight: 4,
    arbitrary: validMessageArb.map((m) => ({ data: m, ok: m.projectId === PROJECT_ID })),
  },
  {
    weight: 2,
    arbitrary: fc
      .tuple(
        validMessageArb,
        fc.constantFrom<(m: Valid) => unknown>(
          (m) => ({ ...m, type: "pinpoint.other" }),
          (m) => ({ ...m, projectId: "not-a-uuid" }),
          (m) => ({ ...m, reviewToken: "" }),
          (m) => ({ ...m, reviewToken: "x".repeat(MAX_REVIEW_TOKEN_LENGTH + 1) }),
          (m) => ({ ...m, reviewToken: 42 }),
          (m) => ({ ...m, expiresAt: "tomorrow" }),
          (m) => ({ ...m, extra: true }),
          (m) => JSON.stringify(m),
          ({ type: _t, ...rest }) => rest,
          ({ reviewToken: _r, ...rest }) => rest,
        ),
      )
      .map(([m, mutate]) => ({ data: mutate(m), ok: false })),
  },
  { weight: 1, arbitrary: fc.anything().map((data) => ({ data, ok: false })) },
);

describe("Property 15: Cross-window messages are accepted only from the expected sender", () => {
  it("stores the token iff origin, source, schema and Project all match", async () => {
    await fc.assert(
      fc.asyncProperty(originArb, sourceKindArb, dataArb, async (origin, kind, { data, ok }) => {
        sessionStorage.setItem(KEY, OLD_TOKEN);
        const auth = createWidgetAuth({
          storage: createBrowserStorage(window),
          projectId: PROJECT_ID,
          apiOrigin: API_ORIGIN,
          window,
        });
        const changes: boolean[] = [];
        auth.onChange((s) => changes.push(s));
        let settled: string | null = null;
        const result = auth.signIn().then((r) => (settled = r));

        window.dispatchEvent(new MessageEvent("message", { origin, source: sourceOf(kind), data }));
        await Promise.resolve();

        const accepted = ok && origin === API_ORIGIN && kind === "popup";
        if (accepted) {
          expect(await result).toBe("ok");
          expect(sessionStorage.getItem(KEY)).toBe((data as Valid).reviewToken);
        } else {
          expect(settled).toBeNull();
          expect(sessionStorage.getItem(KEY)).toBe(OLD_TOKEN);
        }
        // Already signed in with the old token, so the state never flips.
        expect(changes).toEqual([]);
        auth.dispose();
        await result;
      }),
      { numRuns: 200 },
    );
  });
});
