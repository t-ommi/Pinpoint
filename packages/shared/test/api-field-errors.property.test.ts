// Feature: pinpoint-mvp, Property 4: Invalid request fields are reported by name
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { fieldErrors } from "../src/index";
import { mutationArb, requestSpecs } from "./arbitraries/api-requests";

describe("Property 4: Invalid request fields are reported by name", () => {
  describe.each(requestSpecs.map((spec) => [spec.name, spec] as const))("%s", (_name, spec) => {
    /** **Validates: Requirements 17.6, 20.7, 21.4, 22.10, 23.6, 31.1, 31.2** */
    it("accepts the generated valid objects", () => {
      fc.assert(
        fc.property(spec.valid, (input) => {
          expect(spec.schema.safeParse(input).success).toBe(true);
        }),
        { numRuns: 100 },
      );
    });

    /** **Validates: Requirements 17.6, 20.7, 21.4, 22.10, 23.6, 31.1, 31.2** */
    it("rejects any single-field mutation and reports the mutated field by name", () => {
      fc.assert(
        fc.property(mutationArb(spec), ({ field, input }) => {
          const result = spec.schema.safeParse(input);
          expect(result.success).toBe(false);
          if (result.success) return;
          expect(fieldErrors(result.error)).toContain(field);
        }),
        { numRuns: 200 },
      );
    });
  });
});
