import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

describe("test tooling", () => {
  it("runs Vitest with fast-check available", () => {
    fc.assert(
      fc.property(fc.string(), (s) => {
        expect(s.length).toBeGreaterThanOrEqual(0);
      }),
      { numRuns: 100 },
    );
  });
});
