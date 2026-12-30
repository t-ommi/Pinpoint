// Feature: feedback-improvements, Property 6: Recreate scale fits and is maximal
// **Validates: Requirements 4.5**
import fc from "fast-check";
import { describe, it } from "vitest";
import { fitScale } from "./review-workspace";

const dim = fc.integer({ min: 1, max: 10000 });
const size = fc.record({ width: dim, height: dim });

describe("Property 6: Recreate scale fits and is maximal", () => {
  it("fitScale fits the available area and is maximal", () => {
    fc.assert(
      fc.property(size, size, (captured, available) => {
        const s = fitScale(captured, available);
        if (!(s > 0 && s <= 1)) return false;
        const w = captured.width * s;
        const h = captured.height * s;
        const eps = 1e-9;
        if (w > available.width + eps || h > available.height + eps) return false;
        if (captured.width <= available.width && captured.height <= available.height) {
          return s === 1;
        }
        return Math.abs(w - available.width) <= 0.5 || Math.abs(h - available.height) <= 0.5;
      }),
      { numRuns: 100 },
    );
  });
});
