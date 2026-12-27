// Feature: feedback-improvements, Property 15: Edit form text round trip
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ELLIPSIS, LIMITS, joinFeedbackText, splitFeedbackText } from "../src/index";

const NUM_RUNS = 300;
const MAX = LIMITS.feedbackTitle.max;

/** Code points that may appear inside a line, including spaces and the ellipsis. */
const unitArb: fc.Arbitrary<string> = fc.oneof(
  { weight: 10, arbitrary: fc.constantFrom(..."abcXYZ019-_.!?".split("")) },
  { weight: 3, arbitrary: fc.constantFrom(" ", "\t", "\u00a0") },
  { weight: 2, arbitrary: fc.constantFrom("é", "Ж", "中", "😀", "𝒜", ELLIPSIS) },
);

/** One line of Composer text: short, or near and beyond the title limit. */
const lineArb: fc.Arbitrary<string> = fc
  .oneof(
    { weight: 4, arbitrary: fc.integer({ min: 0, max: 30 }) },
    { weight: 1, arbitrary: fc.constantFrom(MAX - 1, MAX, MAX + 1) },
    { weight: 2, arbitrary: fc.integer({ min: MAX - 5, max: MAX * 2 }) },
  )
  .chain((n) => fc.array(unitArb, { minLength: n, maxLength: n }))
  .map((units) => units.join(""));

/** Valid Composer text: lines joined by any newline style, non-blank once trimmed. */
const composerTextArb: fc.Arbitrary<string> = fc
  .tuple(
    fc.array(lineArb, { minLength: 1, maxLength: 5 }),
    fc.array(fc.constantFrom("\n", "\r\n", "\r", "\n\n"), { minLength: 4, maxLength: 4 }),
    fc.constantFrom("", " ", "\n", " \r\n\t"),
    fc.constantFrom("", " ", "\n", "\n \n"),
  )
  .map(([lines, breaks, pre, post]) => {
    const body = lines.map((line, i) => (i === 0 ? line : `${breaks[i - 1]}${line}`)).join("");
    return `${pre}${body}${post}`;
  })
  .filter((text) => splitFeedbackText(text).title !== "");

describe("Property 15: Edit form text round trip", () => {
  /** **Validates: Requirements 9.2, 9.5** */
  it("splitting the joined title and body gives back the same title and body", () => {
    fc.assert(
      fc.property(composerTextArb, (text) => {
        const { title, body } = splitFeedbackText(text);
        expect(splitFeedbackText(joinFeedbackText(title, body))).toEqual({ title, body });
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
