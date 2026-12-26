// Feature: pinpoint-mvp, Property 5: Sign-in return path never leaves the app
//
// **Validates: Requirements 4.7**
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { DEFAULT_SIGNED_IN_PATH, safeCallbackPath } from "./auth-paths";

const RUNS = { numRuns: 200 };

const appOrigin = fc.constantFrom(
  "https://app.pinpoint.test",
  "http://localhost:3000",
  "https://pinpoint.example.com:8443",
);

const SAFE_CHARS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_~";
const safeChunk = (maxLength: number) =>
  fc.string({ unit: fc.constantFrom(...SAFE_CHARS), minLength: 1, maxLength });

/**
 * Relative paths with no control characters, no leading encoded slash or backslash, and no
 * `.`/`..` segments that could collapse into a `//` path. Encoded characters may appear later.
 */
const safeRelativePath = fc
  .tuple(
    fc.array(
      fc.oneof(
        safeChunk(12),
        safeChunk(4).map((s) => `${s}%2F${s}`),
      ),
      {
        minLength: 0,
        maxLength: 5,
      },
    ),
    fc.boolean(),
    fc.option(
      fc.tuple(safeChunk(8), safeChunk(8)).map(([k, v]) => `?${k}=${v}`),
      {
        nil: "",
      },
    ),
    fc.option(
      safeChunk(8).map((h) => `#${h}`),
      { nil: "" },
    ),
  )
  .map(([segments, trailingSlash, query, hash]) => {
    const path = `/${segments.join("/")}${trailingSlash && segments.length > 0 ? "/" : ""}`;
    return `${path}${query}${hash}`;
  });

const host = fc.domain();
const tail = fc.string({ maxLength: 20 });

/** Inputs that must always give the default. */
const offSiteInput = fc.oneof(
  fc.webUrl({ withQueryParameters: true, withFragments: true }),
  fc.tuple(host, tail).map(([h, t]) => `//${h}/${t}`),
  fc.tuple(host, tail).map(([h, t]) => `/\\${h}/${t}`),
  fc.tuple(host, tail).map(([h, t]) => `\\\\${h}/${t}`),
  fc.tuple(host, tail).map(([h, t]) => `\\${h}/${t}`),
  fc
    .tuple(
      fc.constantFrom(
        "javascript:",
        "JavaScript:",
        "data:",
        "vbscript:",
        "mailto:",
        "http:",
        "https:",
        "file:",
      ),
      tail,
    )
    .map(([scheme, t]) => `${scheme}${t}`),
);

/** Adversarial and arbitrary strings, plus non-string values. */
const anyInput = fc.oneof(
  fc.string(),
  fc.string({ unit: "binary" }),
  fc
    .tuple(
      fc.constantFrom(
        "/",
        "//",
        "/\\",
        "\\",
        "/%2f",
        "/%5C",
        "/\t/",
        "/\n/",
        "/a/..//",
        "/./",
        "/../",
        "https://",
        "javascript:",
        "/@",
      ),
      fc.string({
        unit: fc.constantFrom(...SAFE_CHARS, "/", "\\", ".", "%", ":", "@", "?", "#", "\t"),
      }),
    )
    .map(([prefix, rest]) => `${prefix}${rest}`),
  safeRelativePath,
  offSiteInput,
  fc.anything(),
);

describe("Property 5: Sign-in return path never leaves the app", () => {
  it("returns /projects or an unchanged path that stays on appOrigin", () => {
    fc.assert(
      fc.property(anyInput, appOrigin, (input, origin) => {
        const result = safeCallbackPath(input, origin);
        if (result === DEFAULT_SIGNED_IN_PATH) return;
        expect(result).toBe(input);
        expect(result.startsWith("/")).toBe(true);
        expect(result.startsWith("//")).toBe(false);
        expect(result.startsWith("/\\")).toBe(false);
        const resolved = new URL(result, origin);
        expect(resolved.origin).toBe(new URL(origin).origin);
        expect(resolved.pathname.startsWith("//")).toBe(false);
      }),
      RUNS,
    );
  });

  it("returns safe relative paths unchanged", () => {
    fc.assert(
      fc.property(safeRelativePath, appOrigin, (input, origin) => {
        expect(safeCallbackPath(input, origin)).toBe(input);
      }),
      RUNS,
    );
  });

  it("returns /projects for absolute, protocol-relative, backslash and scheme inputs", () => {
    fc.assert(
      fc.property(offSiteInput, appOrigin, (input, origin) => {
        expect(safeCallbackPath(input, origin)).toBe(DEFAULT_SIGNED_IN_PATH);
      }),
      RUNS,
    );
  });
});
