// Feature: pinpoint-mvp, Property 39: Filter state and query string round trip
//
// **Validates: Requirements 21.3, 21.7**
import { CATEGORIES, PRIORITIES, STATUSES, UuidSchema } from "@pinpoint/shared";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  FILTER_KEYS,
  filtersToQuery,
  hasActiveFilters,
  queryToFilters,
  type FeedbackFilters,
} from "./feedback-query";

const RUNS = { numRuns: 200 };

/** Any filter state: each filter independently set to a valid value or cleared. */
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

/** Next.js `searchParams` record for a query string (repeated keys become arrays). */
function toRecord(query: string): Record<string, string | string[]> {
  const record: Record<string, string | string[]> = {};
  const params = new URLSearchParams(query);
  for (const key of new Set(params.keys())) {
    const values = params.getAll(key);
    record[key] = values.length === 1 ? values[0]! : values;
  }
  return record;
}

const VALID_VALUES: Record<(typeof FILTER_KEYS)[number], (value: string) => boolean> = {
  status: (v) => (STATUSES as readonly string[]).includes(v),
  category: (v) => (CATEGORIES as readonly string[]).includes(v),
  priority: (v) => (PRIORITIES as readonly string[]).includes(v),
  authorId: (v) => UuidSchema.safeParse(v).success,
  pageId: (v) => UuidSchema.safeParse(v).success,
};

/** Query strings mixing filter keys, junk keys, valid values and garbage, including repeats. */
const garbageQuery = fc
  .array(
    fc.tuple(
      fc.oneof(fc.constantFrom(...FILTER_KEYS), fc.string({ maxLength: 8 })),
      fc.oneof(
        fc.constantFrom(...STATUSES, ...CATEGORIES),
        fc.uuid(),
        fc.string({ maxLength: 40 }),
      ),
    ),
    { maxLength: 8 },
  )
  .map((pairs) => {
    const params = new URLSearchParams();
    for (const [key, value] of pairs) params.append(key, value);
    return params.toString();
  });

const rawQuery = fc.oneof(
  garbageQuery,
  fc.string({ maxLength: 80 }),
  fc.string({ maxLength: 80 }).map((s) => `?${s}`),
);

describe("Property 39: Filter state and query string round trip", () => {
  it("queryToFilters(filtersToQuery(f)) equals f", () => {
    fc.assert(
      fc.property(filterState, (filters) => {
        expect(queryToFilters(filtersToQuery(filters))).toEqual(filters);
      }),
      RUNS,
    );
  });

  it("uses the API parameter names, in canonical order, with no key for a cleared filter", () => {
    fc.assert(
      fc.property(filterState, (filters) => {
        const query = filtersToQuery(filters);
        expect(query.startsWith("?")).toBe(false);
        const keys = [...new URLSearchParams(query).keys()];
        expect(keys).toEqual(FILTER_KEYS.filter((key) => filters[key] !== undefined));
        expect(query === "").toBe(!hasActiveFilters(filters));
        // Canonical: re-serializing the parsed filters gives the same string.
        expect(filtersToQuery(queryToFilters(query))).toBe(query);
      }),
      RUNS,
    );
  });

  it("string, URLSearchParams and searchParams record inputs agree", () => {
    fc.assert(
      fc.property(fc.oneof(filterState.map(filtersToQuery), rawQuery), (query) => {
        const fromString = queryToFilters(query);
        // URLSearchParams strips exactly one leading `?`, so only add one to a bare query.
        if (!query.startsWith("?")) expect(queryToFilters(`?${query}`)).toEqual(fromString);
        expect(queryToFilters(new URLSearchParams(query))).toEqual(fromString);
        expect(queryToFilters(toRecord(query))).toEqual(fromString);
      }),
      RUNS,
    );
  });

  it("arbitrary query strings never throw and yield only valid or cleared filters", () => {
    fc.assert(
      fc.property(rawQuery, (query) => {
        const filters = queryToFilters(query);
        const params = new URLSearchParams(query);
        for (const key of Object.keys(filters)) {
          expect(FILTER_KEYS as readonly string[]).toContain(key);
        }
        for (const key of FILTER_KEYS) {
          const value = filters[key];
          const values = params.getAll(key);
          if (values.length === 1 && VALID_VALUES[key](values[0]!)) {
            expect(value).toBe(values[0]);
          } else {
            expect(value).toBeUndefined();
          }
        }
      }),
      RUNS,
    );
  });
});
