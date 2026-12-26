// Feature: pinpoint-mvp, Property 14: Invalid page URLs give a typed error
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { MAX_PAGE_URL_LENGTH, normalizePageUrl } from "../src/index";
import type { InvalidPageUrlReason } from "../src/url";
import { invalidPageUrlArb, lowerHostArb, pageUrlArb, pathArb } from "./arbitraries/url";

const REASONS: readonly InvalidPageUrlReason[] = [
  "empty",
  "too_long",
  "unparseable",
  "unsupported_scheme",
];

/** Each Req 7.8 input category paired with the reason it must produce. */
const categorizedInvalidArb: fc.Arbitrary<{ input: string; reason: InvalidPageUrlReason }> =
  fc.oneof(
    fc.constant({ input: "", reason: "empty" as const }),
    fc
      .oneof(
        pathArb.filter((p) => p !== ""),
        fc.constantFrom("page", "?a=1", "#top", "//host.test/x", "./a", "../b"),
      )
      .map((input) => ({ input, reason: "unparseable" as const })),
    fc
      .constantFrom("http://", "https://", "http://exa mple.test/", "http://[::1/", "::::")
      .map((input) => ({ input, reason: "unparseable" as const })),
    fc
      .tuple(
        fc.constantFrom("ftp", "file", "ws", "wss", "mailto", "javascript", "data", "httpx"),
        lowerHostArb,
      )
      .map(([scheme, host]) => ({
        input: `${scheme}://${host}/`,
        reason: "unsupported_scheme" as const,
      })),
    fc.tuple(pageUrlArb, fc.integer({ min: 1, max: 64 })).map(([url, extra]) => {
      const base = url.split("#")[0] ?? url;
      const sep = base.includes("?") ? "&" : "?";
      const pad = Math.max(0, MAX_PAGE_URL_LENGTH - base.length - sep.length - 2) + extra;
      return { input: `${base}${sep}x=${"a".repeat(pad)}`, reason: "too_long" as const };
    }),
  );

describe("Property 14: invalid page URLs give a typed error", () => {
  /** **Validates: Requirements 7.8, 7.10** */
  it("rejects every invalid input with an InvalidPageUrl error and no Canonical_URL", () => {
    fc.assert(
      fc.property(invalidPageUrlArb, (input) => {
        const result = normalizePageUrl(input);
        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.error.type).toBe("InvalidPageUrl");
        expect(REASONS).toContain(result.error.reason);
        expect(result).not.toHaveProperty("value");
      }),
      { numRuns: 300 },
    );
  });

  /** **Validates: Requirements 7.8, 7.10** */
  it("reports the reason matching the input category", () => {
    fc.assert(
      fc.property(categorizedInvalidArb, ({ input, reason }) => {
        const result = normalizePageUrl(input);
        expect(result).toEqual({ ok: false, error: { type: "InvalidPageUrl", reason } });
      }),
      { numRuns: 300 },
    );
  });
});
