// Feature: feedback-improvements, Property 14: Urgent selection
//
// For any generated set of Feedback, `selectUrgent(items, 10)` returns `total` equal to the
// number of non-deleted items with Priority Urgent and Status Open or In progress, and `items`
// equal to the first `min(10, total)` of those items ordered by creation timestamp newest first.
//
// **Validates: Requirements 8.1, 8.3, 13.7**
import { CATEGORIES, PRIORITIES, STATUSES } from "@pinpoint/shared";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { selectUrgent } from "./dashboard";
import type { UrgentCandidate } from "./dashboard";

const RUNS = { numRuns: 200 };
const BASE = Date.UTC(2026, 0, 1);

// A small timestamp range so createdAt ties happen often.
const candidateArb = fc.record({
  title: fc.string({ maxLength: 20 }),
  status: fc.constantFrom(...STATUSES),
  category: fc.constantFrom(...CATEGORIES),
  priority: fc.constantFrom(...PRIORITIES),
  pageUrl: fc.constantFrom("https://site.example.test/", "https://site.example.test/pricing"),
  authorName: fc.constantFrom("Ada", "Grace"),
  minute: fc.integer({ min: 0, max: 15 }),
  deleted: fc.boolean(),
});

const candidatesArb = fc
  .uniqueArray(fc.uuid(), { maxLength: 40 })
  .chain((ids) =>
    fc.tuple(
      fc.constant(ids),
      fc.array(candidateArb, { minLength: ids.length, maxLength: ids.length }),
    ),
  )
  .map(([ids, rows]): UrgentCandidate[] =>
    rows.map(({ minute, deleted, ...rest }, i) => ({
      ...rest,
      id: ids[i]!,
      createdAt: new Date(BASE + minute * 60_000),
      deletedAt: deleted ? new Date(BASE + 86_400_000) : null,
    })),
  );

describe("Property 14: Urgent selection", () => {
  it("counts every matching item and lists the newest 10 of them, newest first", () => {
    fc.assert(
      fc.property(candidatesArb, (candidates) => {
        const matching = candidates.filter(
          (c) =>
            c.deletedAt === null &&
            c.priority === "Urgent" &&
            (c.status === "Open" || c.status === "In progress"),
        );
        const result = selectUrgent(candidates, 10);

        expect(result.total).toBe(matching.length);
        expect(result.items).toHaveLength(Math.min(10, matching.length));

        // The listed items are matching items, newest first (non-increasing createdAt).
        const matchingIds = new Set(matching.map((c) => c.id));
        for (const item of result.items) expect(matchingIds.has(item.id)).toBe(true);
        for (let i = 1; i < result.items.length; i++) {
          expect(result.items[i - 1]!.createdAt.getTime()).toBeGreaterThanOrEqual(
            result.items[i]!.createdAt.getTime(),
          );
        }

        // They are the first min(10, total): no unlisted match is newer than the last listed one.
        const last = result.items.at(-1);
        if (last && result.items.length < matching.length) {
          const listed = new Set(result.items.map((i) => i.id));
          for (const c of matching) {
            if (!listed.has(c.id)) {
              expect(c.createdAt.getTime()).toBeLessThanOrEqual(last.createdAt.getTime());
            }
          }
        }

        // Each listed item carries the stored fields of its Feedback.
        const byId = new Map(candidates.map((c) => [c.id, c]));
        for (const item of result.items) {
          const source = byId.get(item.id)!;
          expect(item).toEqual({
            id: source.id,
            title: source.title,
            status: source.status,
            category: source.category,
            pageUrl: source.pageUrl,
            authorName: source.authorName,
            createdAt: source.createdAt,
          });
        }
      }),
      RUNS,
    );
  });
});
