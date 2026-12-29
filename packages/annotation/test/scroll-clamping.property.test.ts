// @vitest-environment node
// Feature: feedback-improvements, Property 7: Scroll clamping
// **Validates: Requirements 4.6**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { clampScroll } from "../src";

const RUNS = { numRuns: 200 };
const intArb = fc.integer({ min: 0, max: 1_000_000 });

describe("Property 7: Scroll clamping", () => {
  it("stays inside the range, equals in-range requests and is idempotent", () => {
    fc.assert(
      fc.property(intArb, intArb, intArb, intArb, (x, y, maxX, maxY) => {
        const range = { maxX, maxY };
        const result = clampScroll({ x, y }, range);
        expect(result.x).toBeGreaterThanOrEqual(0);
        expect(result.x).toBeLessThanOrEqual(maxX);
        expect(result.y).toBeGreaterThanOrEqual(0);
        expect(result.y).toBeLessThanOrEqual(maxY);
        if (x <= maxX && y <= maxY) expect(result).toEqual({ x, y });
        expect(clampScroll(result, range)).toEqual(result);
      }),
      RUNS,
    );
  });
});
