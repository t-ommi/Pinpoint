// Feature: pinpoint-mvp, Property 24: Anchor print and parse round trip
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseAnchor, printAnchor, type Anchor } from "../src/index";
import { anchorArb, reorderedAnchorArb } from "./arbitraries/anchor";

const NUMBER_FIELDS = ["relativeX", "relativeY", "viewportWidth", "viewportHeight"] as const;

describe("Property 24: Anchor print and parse round trip", () => {
  /** **Validates: Requirements 14.1, 14.2, 14.3, 14.5, 14.6** */
  it("parse(print(a)) equals a, and print(parse(print(a))) equals print(a)", () => {
    fc.assert(
      fc.property(anchorArb, (anchor: Anchor) => {
        const printed = printAnchor(anchor);
        const parsed = parseAnchor(printed);
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;

        // `toEqual`, not `toStrictEqual`: fast-check records have a null prototype, while
        // `JSON.parse` returns plain objects. Field values are what Req 14.6 compares.
        expect(parsed.value).toEqual(anchor);
        for (const field of NUMBER_FIELDS) {
          expect(Object.is(parsed.value[field], anchor[field])).toBe(true);
        }
        expect(printAnchor(parsed.value)).toBe(printed);
      }),
      { numRuns: 200 },
    );
  });

  /** **Validates: Requirements 14.5** */
  it("equal Anchors built with different key insertion orders print identical text", () => {
    fc.assert(
      fc.property(
        anchorArb.chain((anchor) => fc.tuple(fc.constant(anchor), reorderedAnchorArb(anchor))),
        ([anchor, reordered]) => {
          expect(reordered).toEqual(anchor);
          expect(printAnchor(reordered)).toBe(printAnchor(anchor));
        },
      ),
      { numRuns: 200 },
    );
  });
});
