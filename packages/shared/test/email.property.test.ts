// Feature: pinpoint-mvp, Property 6: Email normalization is idempotent and case-insensitive
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { EmailSchema, normalizeEmail } from "../src/index";

/** Whitespace characters that String.prototype.trim removes. */
const whitespace = fc
  .array(fc.constantFrom(" ", "\t", "\n", "\r", "\v", "\f", "\u00a0", "\u2003", "\ufeff"), {
    maxLength: 5,
  })
  .map((cs) => cs.join(""));

/** Re-cases each character of `s` independently (upper or lower), driven by `flags`. */
function recase(s: string, flags: boolean[]): string {
  return Array.from(s)
    .map((c, i) => (flags[i % flags.length] ? c.toUpperCase() : c.toLowerCase()))
    .join("");
}

/** A variation of `e` in letter case and surrounding whitespace. */
const variationOf = (e: string) =>
  fc
    .tuple(whitespace, fc.array(fc.boolean(), { minLength: 1, maxLength: 32 }), whitespace)
    .map(([pre, flags, post]) => `${pre}${recase(e, flags)}${post}`);

describe("Property 6: email normalization is idempotent and case-insensitive", () => {
  /** **Validates: Requirements 4.8, 22.1** */
  it("normalizeEmail is idempotent for any string", () => {
    fc.assert(
      fc.property(fc.oneof(fc.string({ unit: "grapheme" }), fc.emailAddress()), (e) => {
        const once = normalizeEmail(e);
        expect(normalizeEmail(once)).toBe(once);
      }),
      { numRuns: 200 },
    );
  });

  /** **Validates: Requirements 4.8, 22.1** */
  it("case and surrounding-whitespace variations normalize to the same value", () => {
    fc.assert(
      fc.property(
        fc.emailAddress().chain((e) => fc.tuple(fc.constant(e), variationOf(e), variationOf(e))),
        ([e, v1, v2]) => {
          const n = normalizeEmail(e);
          expect(normalizeEmail(v1)).toBe(n);
          expect(normalizeEmail(v2)).toBe(n);
          expect(EmailSchema.parse(v1)).toBe(EmailSchema.parse(e));
        },
      ),
      { numRuns: 200 },
    );
  });
});
