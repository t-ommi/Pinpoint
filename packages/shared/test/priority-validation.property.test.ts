// Feature: feedback-improvements, Property 9: Priority validation
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  CreateFeedbackInput,
  fieldErrors,
  PatchFeedbackInput,
  PRIORITIES,
  SELECTABLE_PRIORITIES,
} from "../src/index";
import { requestSpecs } from "./arbitraries/api-requests";

const validOf = (name: string) => {
  const spec = requestSpecs.find((s) => s.name === name);
  if (!spec) throw new Error(`Missing request spec ${name}`);
  return spec.valid;
};

const selectable: readonly unknown[] = SELECTABLE_PRIORITIES;

/** Any value a client might send as `priority`: every Priority, near misses and non-strings. */
const anyPriorityValueArb: fc.Arbitrary<unknown> = fc.oneof(
  fc.constantFrom(...PRIORITIES),
  fc.constantFrom(...PRIORITIES).map((p) => p.toLowerCase()),
  fc.constantFrom(...PRIORITIES).map((p) => ` ${p}`),
  fc.string({ maxLength: 12 }),
  fc.integer({ min: 0, max: 4 }),
  fc.boolean(),
  fc.constant(null),
  fc.constant({}),
  fc.constant([]),
);

/** None and every value that is not a Priority. */
const rejectedPriorityArb = anyPriorityValueArb.filter((v) => !selectable.includes(v));

describe("Property 9: Priority validation", () => {
  /** **Validates: Requirements 5.7, 6.3** */
  it("accepts a creation body exactly when priority is Low, Medium, High or Urgent", () => {
    fc.assert(
      fc.property(
        validOf("CreateFeedbackInput"),
        fc.option(anyPriorityValueArb, { nil: undefined }),
        (body, priority) => {
          const { priority: _p, ...rest } = body;
          const input = priority === undefined ? rest : { ...rest, priority };
          const result = CreateFeedbackInput.safeParse(input);
          expect(result.success).toBe(selectable.includes(priority));
          if (result.success) {
            expect(result.data.priority).toBe(priority);
          } else {
            expect(fieldErrors(result.error)).toContain("priority");
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  /** **Validates: Requirements 5.7, 6.3** */
  it("rejects a triage PATCH body whose priority is None or not a Priority", () => {
    fc.assert(
      fc.property(
        validOf("PatchFeedbackInput (triage)"),
        rejectedPriorityArb,
        (body, priority) => {
          const result = PatchFeedbackInput.safeParse({ ...body, priority });
          expect(result.success).toBe(false);
          if (result.success) return;
          expect(fieldErrors(result.error)).toContain("priority");
        },
      ),
      { numRuns: 200 },
    );
  });

  /** **Validates: Requirements 6.3** */
  it("accepts a triage PATCH body whose priority is Low, Medium, High or Urgent", () => {
    fc.assert(
      fc.property(
        validOf("PatchFeedbackInput (triage)"),
        fc.constantFrom(...SELECTABLE_PRIORITIES),
        (body, priority) => {
          const result = PatchFeedbackInput.safeParse({ ...body, priority });
          expect(result.success).toBe(true);
        },
      ),
      { numRuns: 100 },
    );
  });
});
