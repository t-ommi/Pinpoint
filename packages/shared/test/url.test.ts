import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  isOriginAllowed,
  normalizeOrigin,
  normalizePageUrl,
  originOf,
  type CanonicalUrl,
} from "../src/index";
import { invalidOriginArb, invalidPageUrlArb, originArb, pageUrlArb } from "./arbitraries/url";

function canonical(raw: string): string {
  const result = normalizePageUrl(raw);
  if (!result.ok) throw new Error(`expected ${raw} to normalize, got ${result.error.reason}`);
  return result.value;
}

describe("normalizePageUrl", () => {
  it("lowercases scheme and host, drops the default port and keeps other ports", () => {
    expect(canonical("HTTPS://Example.TEST:443/Path")).toBe("https://example.test/Path");
    expect(canonical("http://Example.test:80/")).toBe("http://example.test/");
    expect(canonical("http://example.test:443/")).toBe("http://example.test:443/");
    expect(canonical("https://example.test:8443")).toBe("https://example.test:8443/");
  });

  it("keeps path case and trailing slash, and outputs an empty path as /", () => {
    expect(canonical("https://a.test")).toBe("https://a.test/");
    expect(canonical("https://a.test/Docs/")).toBe("https://a.test/Docs/");
    expect(canonical("https://a.test/Docs")).toBe("https://a.test/Docs");
  });

  it("drops userinfo and the fragment", () => {
    expect(canonical("https://user:pw@a.test/x?b=1#frag?c=2")).toBe("https://a.test/x?b=1");
  });

  it("removes tracking parameters case-sensitively and omits an empty ?", () => {
    expect(canonical("https://a.test/?utm_source=x&fbclid=1&gclid=2")).toBe("https://a.test/");
    expect(canonical("https://a.test/?")).toBe("https://a.test/");
    expect(canonical("https://a.test/?UTM_source=x&Fbclid=1&utm=3")).toBe(
      "https://a.test/?Fbclid=1&UTM_source=x&utm=3",
    );
    // Decoded name is compared: %75 is "u".
    expect(canonical("https://a.test/?%75tm_term=x&a=1")).toBe("https://a.test/?a=1");
  });

  it("stable-sorts by decoded name, keeps raw segments and empty values, drops empty segments", () => {
    expect(canonical("https://a.test/?b=2&a=2&&b=1&a=1&c=&d")).toBe(
      "https://a.test/?a=2&a=1&b=2&b=1&c=&d",
    );
    expect(canonical("https://a.test/?q=a+b&p=%20")).toBe("https://a.test/?p=%20&q=a+b");
    // %41 decodes to "A", which sorts before "B".
    expect(canonical("https://a.test/?B=1&%41=2")).toBe("https://a.test/?%41=2&B=1");
    // A malformed name is compared raw.
    expect(canonical("https://a.test/?z=1&%E0=2")).toBe("https://a.test/?%E0=2&z=1");
  });

  it("returns typed errors for invalid input", () => {
    const reason = (raw: string) => {
      const r = normalizePageUrl(raw);
      return r.ok ? null : r.error;
    };
    expect(reason("")).toEqual({ type: "InvalidPageUrl", reason: "empty" });
    expect(reason(`https://a.test/${"a".repeat(2048)}`)).toEqual({
      type: "InvalidPageUrl",
      reason: "too_long",
    });
    expect(reason("/relative/path")).toEqual({ type: "InvalidPageUrl", reason: "unparseable" });
    expect(reason("http://")).toEqual({ type: "InvalidPageUrl", reason: "unparseable" });
    expect(reason("ftp://a.test/")).toEqual({
      type: "InvalidPageUrl",
      reason: "unsupported_scheme",
    });
    expect(reason("javascript:alert(1)")).toEqual({
      type: "InvalidPageUrl",
      reason: "unsupported_scheme",
    });
  });

  it("accepts a URL of exactly 2,048 characters", () => {
    const base = "https://a.test/";
    expect(normalizePageUrl(base + "a".repeat(2048 - base.length)).ok).toBe(true);
  });
});

describe("normalizeOrigin", () => {
  it("lowercases, drops the default port and one trailing slash", () => {
    expect(normalizeOrigin("HTTPS://App.Example.TEST:443/")).toEqual({
      ok: true,
      value: "https://app.example.test",
    });
    expect(normalizeOrigin("http://localhost:3000")).toEqual({
      ok: true,
      value: "http://localhost:3000",
    });
  });

  it("rejects paths, queries, fragments, userinfo, wildcards and other schemes", () => {
    for (const raw of [
      "",
      "https://a.test/path",
      "https://a.test//",
      "https://a.test?",
      "https://a.test/?q=1",
      "https://a.test#x",
      "https://u:p@a.test",
      "https://*.a.test",
      "*",
      "ftp://a.test",
      "a.test",
      "null",
    ]) {
      expect(normalizeOrigin(raw).ok, raw).toBe(false);
    }
  });
});

describe("originOf and isOriginAllowed", () => {
  it("returns the origin of an http(s) URL and null otherwise", () => {
    expect(originOf("https://A.test:443/x?y#z")).toBe("https://a.test");
    expect(originOf(canonical("http://a.test:8080/p"))).toBe("http://a.test:8080");
    expect(originOf("ftp://a.test/")).toBeNull();
    expect(originOf("not a url")).toBeNull();
  });

  it("matches the Base_URL origin or an Allowed_Origins entry after normalization", () => {
    const base = "https://site.test/app/";
    expect(isOriginAllowed("https://SITE.test", base, [])).toBe(true);
    expect(
      isOriginAllowed("https://staging.site.test", base, ["HTTPS://Staging.Site.test:443/"]),
    ).toBe(true);
    expect(isOriginAllowed("http://site.test", base, [])).toBe(false);
    expect(isOriginAllowed("https://site.test:8443", base, [])).toBe(false);
    expect(isOriginAllowed("null", base, ["null"])).toBe(false);
    expect(isOriginAllowed("https://other.test", base, ["https://*.test", "bad"])).toBe(false);
  });

  it("accepts the origin of any canonical URL whose Base_URL it came from", () => {
    const url = canonical("https://site.test/a") as CanonicalUrl;
    expect(isOriginAllowed(originOf(url), "https://site.test/", [])).toBe(true);
  });
});

describe("URL arbitraries", () => {
  it("generate inputs in the expected valid and invalid classes", () => {
    fc.assert(
      fc.property(pageUrlArb, (u) => normalizePageUrl(u).ok),
      { numRuns: 300 },
    );
    fc.assert(
      fc.property(invalidPageUrlArb, (u) => !normalizePageUrl(u).ok),
      { numRuns: 300 },
    );
    fc.assert(
      fc.property(originArb, (o) => normalizeOrigin(o).ok),
      { numRuns: 300 },
    );
    fc.assert(
      fc.property(invalidOriginArb, (o) => !normalizeOrigin(o).ok),
      { numRuns: 300 },
    );
  });
});
