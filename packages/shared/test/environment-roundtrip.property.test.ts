// Feature: feedback-improvements, Property 2: Environment round trip
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { EnvironmentSchema, type EnvironmentSnapshot } from "../src/index";
import { environmentArb } from "./arbitraries/environment";

describe("Property 2: Environment round trip", () => {
  /** **Validates: Requirements 2.1, 2.8** */
  it("EnvironmentSchema.parse(JSON.parse(JSON.stringify(s))) equals s", () => {
    fc.assert(
      fc.property(environmentArb, (snapshot: EnvironmentSnapshot) => {
        expect(EnvironmentSchema.safeParse(snapshot).success).toBe(true);
        const parsed = EnvironmentSchema.parse(JSON.parse(JSON.stringify(snapshot)));
        // `toEqual`, not `toStrictEqual`: fast-check records have a null prototype, while
        // `JSON.parse` returns plain objects. Field values are what Req 2.8 compares.
        expect(parsed).toEqual(snapshot);
        expect(Object.keys(parsed).sort()).toEqual(Object.keys(snapshot).sort());
      }),
      { numRuns: 200 },
    );
  });
});
