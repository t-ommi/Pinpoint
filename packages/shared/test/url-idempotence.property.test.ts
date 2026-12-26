// Feature: pinpoint-mvp, Property 12: Normalization is idempotent
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { normalizePageUrl } from "../src/index";
import { pageUrlArb } from "./arbitraries/url";

describe("Property 12: normalization is idempotent", () => {
  /** **Validates: Requirements 7.6** */
  it("normalizing a Canonical_URL again returns the same Canonical_URL", () => {
    fc.assert(
      fc.property(pageUrlArb, (input) => {
        const first = normalizePageUrl(input);
        expect(first.ok).toBe(true);
        if (!first.ok) return;

        const second = normalizePageUrl(first.value);
        expect(second.ok).toBe(true);
        if (!second.ok) return;

        expect(second.value).toBe(first.value);
      }),
      { numRuns: 300 },
    );
  });
});
