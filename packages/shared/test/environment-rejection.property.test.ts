// Feature: feedback-improvements, Property 3: Environment rejection names the field
//
// Covers the Environment_Schema half of Property 3. The API half (`environment` appearing in the
// `fieldErrors` of a Feedback creation body) depends on CreateFeedbackInput gaining an
// `environment` field, which task 1.12 adds.
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { EnvironmentSchema, fieldErrors, parseEnvironmentValue } from "../src/index";
import { invalidEnvironmentArb } from "./arbitraries/environment";

/** True when the issue's path, or its list of unrecognized keys, names `field`. */
function issueNames(
  issue: { code: string; path: PropertyKey[]; keys?: string[] },
  field: string,
): boolean {
  if (issue.code === "unrecognized_keys" && issue.path.length === 0) {
    return issue.keys?.includes(field) ?? false;
  }
  return issue.path[0] === field;
}

describe("Property 3: Environment rejection names the field", () => {
  /** **Validates: Requirements 2.2, 2.4** */
  it("rejects a snapshot with one invalid field or unknown key and names only that field", () => {
    fc.assert(
      fc.property(invalidEnvironmentArb, ({ value, field }) => {
        const result = EnvironmentSchema.safeParse(value);
        expect(result.success).toBe(false);
        if (result.success) return;

        expect(result.error.issues.length).toBeGreaterThan(0);
        for (const issue of result.error.issues) {
          expect(issueNames(issue, field)).toBe(true);
        }
        expect(fieldErrors(result.error, "environment")).toEqual([field]);
        expect(parseEnvironmentValue(value)).toBeNull();
      }),
      { numRuns: 200 },
    );
  });
});
