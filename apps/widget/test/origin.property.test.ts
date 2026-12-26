// Feature: pinpoint-mvp, Property 2: Widget API origin derivation
// **Validates: Requirements 2.4, 2.5**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { deriveApiOrigin } from "../src/origin";

const RUNS = { numRuns: 200 };

const scheme = fc.constantFrom("http", "https", "HTTP", "Https");
const port = fc.option(fc.integer({ min: 1, max: 65535 }), { nil: undefined });
const suffix = fc.constantFrom("", "/", "/widget.js", "/a/b/widget.js?v=1", "/w.js#x", "?x=1");

const DEFAULT_PORT: Record<string, number> = { http: 80, https: 443 };

/** Independently computed expected origin for a constructed absolute http(s) URL. */
function expectedOrigin(s: string, host: string, p: number | undefined): string {
  const lower = s.toLowerCase();
  const portPart = p === undefined || p === DEFAULT_PORT[lower] ? "" : `:${p}`;
  return `${lower}://${host}${portPart}`;
}

/** Oracle from the property statement: `new URL(src).origin` for absolute http(s), else error. */
function oracle(src: string): string | null {
  try {
    const url = new URL(src);
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}

describe("Property 2: Widget API origin derivation", () => {
  it("returns the scheme, host and port of any absolute http(s) URL", () => {
    fc.assert(
      fc.property(scheme, fc.domain(), port, suffix, (s, host, p, rest) => {
        const src = `${s}://${host}${p === undefined ? "" : `:${p}`}${rest}`;
        const result = deriveApiOrigin(src);
        expect(result).toEqual({ ok: true, value: expectedOrigin(s, host, p) });
        expect(result).toEqual({ ok: true, value: new URL(src).origin });
      }),
      RUNS,
    );
  });

  it("returns an error for absolute URLs with a non-http(s) scheme", () => {
    const otherScheme = fc
      .stringMatching(/^[a-z][a-z0-9+.-]{0,9}$/)
      .filter((s) => s !== "http" && s !== "https");
    fc.assert(
      fc.property(otherScheme, fc.domain(), suffix, (s, host, rest) => {
        const result = deriveApiOrigin(`${s}://${host}${rest}`);
        expect(result.ok).toBe(false);
      }),
      RUNS,
    );
  });

  it("returns an error for relative, empty and non-string sources", () => {
    const relative = fc.oneof(
      fc.constant(""),
      fc.stringMatching(/^\s+$/),
      suffix.map((r) => `/static${r}`),
      fc.domain().map((d) => `//${d}/widget.js`),
      fc.stringMatching(/^[a-z0-9_-]{1,20}\.js$/),
    );
    const nonString = fc.oneof(
      fc.constant(null),
      fc.constant(undefined),
      fc.integer(),
      fc.object(),
    );
    fc.assert(
      fc.property(fc.oneof(relative, nonString), (src) => {
        const result = deriveApiOrigin(src);
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error.kind).toBe("invalid_api_origin");
      }),
      RUNS,
    );
  });

  it("agrees with new URL(src).origin on arbitrary strings", () => {
    const anyString = fc.oneof(
      fc.string(),
      fc.webUrl({ validSchemes: ["http", "https", "ftp", "ws"], withQueryParameters: true }),
      fc.tuple(scheme, fc.string()).map(([s, rest]) => `${s}:${rest}`),
    );
    fc.assert(
      fc.property(anyString, (src) => {
        const expected = oracle(src);
        const result = deriveApiOrigin(src);
        if (expected === null) expect(result.ok).toBe(false);
        else expect(result).toEqual({ ok: true, value: expected });
      }),
      RUNS,
    );
  });
});
