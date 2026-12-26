// fast-check generators for bounded text fields (Property 3).
//
// Lengths are counted in Unicode code points, as Zod 4's string `.min` and `.max` count them (a
// surrogate pair is one character; a lone surrogate is one character). Core lengths
// are biased towards the bounds (min - 1, min, max, max + 1), and cores may be wrapped in
// whitespace that `String.prototype.trim` removes.
import * as fc from "fast-check";

/** Whitespace characters that `String.prototype.trim` removes. */
export const TRIMMED_WHITESPACE = [" ", "\t", "\n", "\r", "\v", "\f", "\u00a0", "\u2003", "\ufeff"];

export const whitespaceArb: fc.Arbitrary<string> = fc
  .array(fc.constantFrom(...TRIMMED_WHITESPACE), { maxLength: 4 })
  .map((cs) => cs.join(""));

/** Non-whitespace single code points, of one or two UTF-16 code units. */
const solidUnitArb: fc.Arbitrary<string> = fc.oneof(
  { weight: 10, arbitrary: fc.constantFrom(..."abcXYZ019-_.!?".split("")) },
  { weight: 2, arbitrary: fc.constantFrom("é", "Ж", "中", "€") },
  { weight: 1, arbitrary: fc.constantFrom("😀", "𝒜") },
);

/** Inner code points, which may include whitespace. */
const innerUnitArb: fc.Arbitrary<string> = fc.oneof(
  { weight: 6, arbitrary: solidUnitArb },
  { weight: 1, arbitrary: fc.constantFrom(...TRIMMED_WHITESPACE) },
);

/** A string of exactly `length` code points that starts and ends with a non-whitespace one. */
const coreOfLength = (length: number): fc.Arbitrary<string> => {
  if (length === 0) return fc.constant("");
  if (length === 1) return solidUnitArb;
  return fc
    .tuple(
      solidUnitArb,
      fc.array(innerUnitArb, { minLength: length - 2, maxLength: length - 2 }),
      solidUnitArb,
    )
    .map(([first, inner, last]) => `${first}${inner.join("")}${last}`);
};

/** Core lengths biased towards the edges of `[min, max]`. */
export const boundaryLengthArb = (min: number, max: number): fc.Arbitrary<number> =>
  fc.oneof(
    fc.constantFrom(...new Set([Math.max(0, min - 1), min, max, max + 1])),
    fc.integer({ min: 0, max: max + 10 }),
  );

/**
 * Strings whose trimmed length lies near the bounds `[min, max]`. When `pad` is true, the core is
 * wrapped in trimmable whitespace. Arbitrary strings are mixed in for breadth.
 */
export const boundedCandidateArb = (min: number, max: number, pad = true): fc.Arbitrary<string> =>
  fc.oneof(
    {
      weight: 8,
      arbitrary: fc
        .tuple(
          pad ? whitespaceArb : fc.constant(""),
          boundaryLengthArb(min, max).chain(coreOfLength),
          pad ? whitespaceArb : fc.constant(""),
        )
        .map(([pre, core, post]) => `${pre}${core}${post}`),
    },
    { weight: 1, arbitrary: fc.string({ maxLength: max + 5 }) },
  );

const emailCharArb = fc.constantFrom(..."abcdefxyzABCXYZ0189._-".split(""));

/**
 * Well-formed email addresses (one `@`, non-empty local and domain parts, ASCII only) whose
 * normalized length is near `max`, optionally wrapped in whitespace.
 */
export const emailCandidateArb = (max: number): fc.Arbitrary<string> =>
  fc
    .tuple(
      fc.oneof(fc.constantFrom(max - 1, max, max + 1), fc.integer({ min: 3, max: max + 10 })),
      fc.integer({ min: 1, max: 64 }),
      whitespaceArb,
      whitespaceArb,
    )
    .chain(([total, localLength, pre, post]) => {
      const local = Math.min(localLength, total - 2);
      const domain = total - 1 - local;
      return fc
        .tuple(
          fc.array(emailCharArb, { minLength: local, maxLength: local }),
          fc.array(emailCharArb, { minLength: domain, maxLength: domain }),
        )
        .map(([l, d]) => `${pre}${l.join("")}@${d.join("")}${post}`);
    });
