// Feature: feedback-improvements, Property 3: Environment rejection names the field
//
// Covers both halves of Property 3: the Environment_Schema names the invalid field, and a
// Feedback creation body with an invalid `environment` value reports `environment` in its
// `fieldErrors`.
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  CATEGORIES,
  CreateFeedbackInput,
  EnvironmentSchema,
  fieldErrors,
  parseEnvironmentValue,
  SELECTABLE_PRIORITIES,
} from "../src/index";
import { anchorArb } from "./arbitraries/anchor";
import { invalidEnvironmentArb } from "./arbitraries/environment";

/** Valid Feedback creation bodies without an `environment` field. */
const creationBodyArb = fc.record({
  pageUrl: fc.constant("https://example.test/page"),
  title: fc.constantFrom("Button overlaps", "Typo in footer"),
  body: fc.constantFrom("", "It covers the footer."),
  category: fc.constantFrom(...CATEGORIES),
  anchor: anchorArb,
  priority: fc.constantFrom(...SELECTABLE_PRIORITIES),
});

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

  /** **Validates: Requirements 2.4** */
  it("names environment when a Feedback creation body carries an invalid snapshot", () => {
    fc.assert(
      fc.property(creationBodyArb, invalidEnvironmentArb, (body, { value }) => {
        expect(CreateFeedbackInput.safeParse(body).success).toBe(true);
        const result = CreateFeedbackInput.safeParse({ ...body, environment: value });
        expect(result.success).toBe(false);
        if (result.success) return;
        expect(fieldErrors(result.error)).toContain("environment");
      }),
      { numRuns: 200 },
    );
  });
});
