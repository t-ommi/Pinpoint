// Feature: pinpoint-mvp, Property 44: Counts and grouping are consistent
//
// **Validates: Requirements 24.3, 24.4, 25.1**
import { CATEGORIES, STATUSES } from "@pinpoint/shared";
import type { Category, Status } from "@pinpoint/shared";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { countByStatus } from "./feedback-counts";
import { groupByPage } from "./feedback-query";

const RUNS = { numRuns: 200 };

type Item = {
  id: string;
  pageId: string;
  canonicalUrl: string;
  createdAt: string;
  status: Status;
  category: Category;
};

// A small pool so groups have several items; includes URLs whose code-unit order differs from
// locale order (uppercase before lowercase, non-ASCII after ASCII).
const URL_POOL = [
  "https://example.com/",
  "https://example.com/A",
  "https://example.com/a",
  "https://example.com/about",
  "https://example.com/caf\u00e9",
  "https://example.com/z?q=1",
  "https://other.example.com/",
] as const;
const pageIdOf = (url: string) => `page-${URL_POOL.indexOf(url as (typeof URL_POOL)[number])}`;

// Few distinct timestamps so equal-time ties (ID descending) occur often.
const BASE = Date.UTC(2026, 0, 1);
const createdAt = fc
  .integer({ min: 0, max: 5 })
  .map((n) => new Date(BASE + n * 60_000).toISOString());

const items: fc.Arbitrary<Item[]> = fc
  .uniqueArray(
    fc.record({
      id: fc.uuid(),
      canonicalUrl: fc.constantFrom(...URL_POOL),
      createdAt,
      status: fc.constantFrom(...STATUSES),
      category: fc.constantFrom(...CATEGORIES),
    }),
    { selector: (i) => i.id, maxLength: 40 },
  )
  .map((list) => list.map((i) => ({ ...i, pageId: pageIdOf(i.canonicalUrl) })));

const codeUnitLess = (a: string, b: string) => a < b;

/** True when `a` must come before `b` within a group: newer first, then ID descending. */
function before(a: Item, b: Item): boolean {
  const ta = Date.parse(a.createdAt);
  const tb = Date.parse(b.createdAt);
  return ta !== tb ? ta > tb : a.id > b.id;
}

describe("Property 44: Counts and grouping are consistent", () => {
  it("countByStatus: total is the list length and the sum of per-Status buckets", () => {
    fc.assert(
      fc.property(items, (list) => {
        const { total, byStatus } = countByStatus(list);
        expect(Object.keys(byStatus).sort()).toEqual([...STATUSES].sort());
        expect(total).toBe(list.length);
        expect(STATUSES.reduce((sum, s) => sum + byStatus[s], 0)).toBe(total);
        for (const s of STATUSES) {
          expect(byStatus[s]).toBe(list.filter((i) => i.status === s).length);
        }
      }),
      RUNS,
    );
  });

  it("countByStatus on one Page's items gives that Page's Open count", () => {
    const open = STATUSES[0];
    fc.assert(
      fc.property(items, fc.constantFrom(...URL_POOL), (list, url) => {
        const onPage = list.filter((i) => i.canonicalUrl === url);
        expect(countByStatus(onPage).byStatus[open]).toBe(
          onPage.filter((i) => i.status === open).length,
        );
      }),
      RUNS,
    );
  });

  it("groupByPage partitions the input into sorted, newest-first groups", () => {
    fc.assert(
      fc.property(items, (list) => {
        const snapshot = list.map((i) => i.id);
        const groups = groupByPage(list);

        // Input unchanged.
        expect(list.map((i) => i.id)).toEqual(snapshot);

        // Keys unique and ascending in code-unit order.
        for (let k = 1; k < groups.length; k++) {
          expect(codeUnitLess(groups[k - 1]!.canonicalUrl, groups[k]!.canonicalUrl)).toBe(true);
        }

        // Every item exactly once, under its own Page.
        const seen = groups.flatMap((g) => g.items);
        expect(seen).toHaveLength(list.length);
        expect(new Set(seen.map((i) => i.id)).size).toBe(list.length);
        expect(new Set(seen)).toEqual(new Set(list));
        for (const g of groups) {
          expect(g.items.length).toBeGreaterThan(0);
          for (const i of g.items) {
            expect(i.canonicalUrl).toBe(g.canonicalUrl);
            expect(i.pageId).toBe(g.pageId);
          }
          for (let k = 1; k < g.items.length; k++) {
            expect(before(g.items[k - 1]!, g.items[k]!)).toBe(true);
          }
        }

        // Group sizes match per-Page counts and sum to the total.
        for (const g of groups) {
          expect(g.items.length).toBe(list.filter((i) => i.canonicalUrl === g.canonicalUrl).length);
        }
        expect(groups.reduce((sum, g) => sum + g.items.length, 0)).toBe(countByStatus(list).total);
      }),
      RUNS,
    );
  });
});
