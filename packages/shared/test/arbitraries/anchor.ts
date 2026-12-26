// fast-check generators for Anchor objects, shared by the Anchor_Parser and Anchor_Printer tests
// (Properties for Req 14.3 to 14.6).
//
// String lengths are counted in UTF-16 code units, as Zod's `.min` and `.max` count them. Lengths
// are biased towards the schema bounds, and characters mix 1-, 2-, 3- and 4-byte UTF-8 sequences
// together with JSON characters that need escaping.
import * as fc from "fast-check";
import { MAX_ANCHOR_BYTES, printAnchor, utf8ByteLength, type Anchor } from "../../src/index";

/** One- or two-code-unit strings: ASCII, JSON escapes, 2-byte, 3-byte and 4-byte characters. */
const unitArb: fc.Arbitrary<string> = fc.oneof(
  { weight: 12, arbitrary: fc.constantFrom(..."abcXYZ019-_.#>: ".split("")) },
  { weight: 1, arbitrary: fc.constantFrom('"', "\\", "\n", "\t", "\u0000") },
  { weight: 2, arbitrary: fc.constantFrom("é", "ß", "Ж", "ñ") },
  { weight: 2, arbitrary: fc.constantFrom("中", "あ", "€", "\u200b") },
  { weight: 1, arbitrary: fc.constantFrom("😀", "🎯", "𝒜") },
);

/** Joins `units` up to exactly `length` code units, never splitting a surrogate pair. */
function fitLength(units: readonly string[], length: number): string {
  let out = "";
  for (const unit of units) {
    if (out.length + unit.length > length) continue;
    out += unit;
    if (out.length === length) break;
  }
  return out.padEnd(length, "a");
}

/** Strings of `min` to `max` code units, with `min` and `max` themselves generated often. */
export const boundedTextArb = (min: number, max: number): fc.Arbitrary<string> =>
  fc
    .oneof(fc.constant(min), fc.constant(max), fc.integer({ min, max }))
    .chain((length) =>
      fc
        .array(unitArb, { minLength: length, maxLength: length })
        .map((units) => fitLength(units, length)),
    );

/** Fractions in [0, 1], including exactly 0 and 1 and never `-0`. */
export const fractionArb: fc.Arbitrary<number> = fc
  .oneof(
    fc.constant(0),
    fc.constant(1),
    fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true }),
  )
  .map((n) => (Object.is(n, -0) ? 0 : n));

/** Viewport sizes in [1, 100000], including both bounds. */
export const viewportSizeArb: fc.Arbitrary<number> = fc.oneof(
  fc.constant(1),
  fc.constant(100_000),
  fc.integer({ min: 1, max: 100_000 }),
);

export const stableAttributesArb: fc.Arbitrary<Anchor["stableAttributes"]> = fc.record(
  {
    "data-review-id": boundedTextArb(1, 256),
    "data-testid": boundedTextArb(1, 256),
    id: boundedTextArb(1, 256),
  },
  { requiredKeys: [] },
);

/** Any object accepted by `AnchorV1Schema`, regardless of its printed size. */
export const anchorShapeArb: fc.Arbitrary<Anchor> = fc.record({
  version: fc.constant(1 as const),
  tagName: boundedTextArb(1, 64),
  selector: boundedTextArb(1, 1024),
  stableAttributes: stableAttributesArb,
  ariaLabel: fc.option(boundedTextArb(0, 256)),
  textExcerpt: fc.option(boundedTextArb(0, 120)),
  relativeX: fractionArb,
  relativeY: fractionArb,
  viewportWidth: viewportSizeArb,
  viewportHeight: viewportSizeArb,
});

/** Valid Anchors whose printed JSON fits in `MAX_ANCHOR_BYTES`, so `parseAnchor` accepts them. */
export const anchorArb: fc.Arbitrary<Anchor> = anchorShapeArb.filter(
  (anchor) => utf8ByteLength(printAnchor(anchor)) <= MAX_ANCHOR_BYTES,
);

/**
 * A copy of `anchor` with top-level and `stableAttributes` keys inserted in a generated order.
 * The result is equal to `anchor` but `Object.keys` order differs.
 */
export const reorderedAnchorArb = (anchor: Anchor): fc.Arbitrary<Anchor> =>
  fc
    .tuple(
      fc.shuffledSubarray(Object.keys(anchor), { minLength: Object.keys(anchor).length }),
      fc.shuffledSubarray(Object.keys(anchor.stableAttributes), {
        minLength: Object.keys(anchor.stableAttributes).length,
      }),
    )
    .map(([keys, attrKeys]) => {
      const source = anchor as unknown as Record<string, unknown>;
      const attrs = anchor.stableAttributes as Record<string, string>;
      const stableAttributes = Object.fromEntries(attrKeys.map((k) => [k, attrs[k]]));
      return Object.fromEntries(
        keys.map((k) => [k, k === "stableAttributes" ? stableAttributes : source[k]]),
      ) as Anchor;
    });
