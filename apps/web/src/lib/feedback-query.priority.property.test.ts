// Feature: feedback-improvements, Property 13: Filter state survives the query string
//
// **Validates: Requirements 7.5, 7.6**
import { CATEGORIES, PRIORITIES, STATUSES } from "@pinpoint/shared";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { filtersToQuery, queryToFilters, type FeedbackFilters } from "./feedback-query";

const RUNS = { numRuns: 200 };

/** Any filter state over Status, Category, Priority, author and Page, each set or cleared. */
const filterState: fc.Arbitrary<FeedbackFilters> = fc.record(
  {
    status: fc.constantFrom(...STATUSES),
    category: fc.constantFrom(...CATEGORIES),
    priority: fc.constantFrom(...PRIORITIES),
    authorId: fc.uuid(),
    pageId: fc.uuid(),
  },
  { requiredKeys: [] },
);

describe("Property 13: Filter state survives the query string", () => {
  it("writing a filter state to the query string and reading it back yields the same state", () => {
    fc.assert(
      fc.property(filterState, (filters) => {
        const query = filtersToQuery(filters);
        expect(queryToFilters(query)).toEqual(filters);
        expect(queryToFilters(`?${query}`)).toEqual(filters);
        expect(queryToFilters(new URLSearchParams(query))).toEqual(filters);
      }),
      RUNS,
    );
  });

  it("writes the priority parameter exactly when Priority is set", () => {
    fc.assert(
      fc.property(filterState, (filters) => {
        const params = new URLSearchParams(filtersToQuery(filters));
        if (filters.priority === undefined) {
          expect(params.has("priority")).toBe(false);
        } else {
          expect(params.getAll("priority")).toEqual([filters.priority]);
        }
      }),
      RUNS,
    );
  });

  it("clearing Priority leaves no priority parameter and keeps the other filters", () => {
    fc.assert(
      fc.property(filterState, (filters) => {
        const { priority: _priority, ...cleared } = filters;
        const query = filtersToQuery(cleared);
        expect(new URLSearchParams(query).has("priority")).toBe(false);
        expect(queryToFilters(query)).toEqual(cleared);
        expect(queryToFilters(query).priority).toBeUndefined();
      }),
      RUNS,
    );
  });
});
