// Feature: feedback-improvements, Property 19: Deleted_View grouping
//
// For any set of Feedback and Replies with random deletion states, groupDeletedItems lists every
// deleted Feedback once as a top-level entry with its non-deleted Replies nested under it; lists
// every deleted Reply of a non-deleted Feedback once as a top-level entry; lists no Reply of a
// deleted Feedback at top level; contains no non-deleted item at top level; and orders top-level
// entries by deleted timestamp newest first.
//
// **Validates: Requirements 15.1, 15.8**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { groupDeletedItems } from "./deleted";
import type { DeletedFeedbackRow, DeletedReplyRow } from "./deleted";

const projectId = "00000000-0000-4000-8000-000000000001";
const base = Date.UTC(2026, 0, 1);

/** A lowercase UUID whose last group is `n`, with a one-letter prefix per kind. */
const uuid = (prefix: string, n: number) =>
  `${prefix}0000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

/** A few minutes only, so equal deleted timestamps are common. */
const deletedAt = fc.option(
  fc.integer({ min: 0, max: 4 }).map((m) => new Date(base + m * 60_000)),
  { nil: null },
);

function feedbackRow(n: number, deleted: Date | null): DeletedFeedbackRow {
  return {
    id: uuid("f", n),
    pageId: uuid("a", 1),
    authorId: uuid("b", 1),
    title: `Feedback ${n}`,
    body: `Body ${n}`,
    category: "BUG",
    status: "OPEN",
    priority: "HIGH",
    anchor: null,
    environment: null,
    pinNumber: n + 1,
    contentVersion: 1,
    editedAt: null,
    createdAt: new Date(base - 60_000),
    resolvedAt: null,
    area: null,
    groupItems: null,
    markupVersion: 1,
    markupEditedAt: null,
    deletedAt: deleted,
    deletedById: deleted === null ? null : uuid("c", 1),
    page: { projectId, canonicalUrl: `https://site.test/page-${n}` },
    author: { name: "Ada Author" },
    deletedBy: deleted === null ? null : { name: "Olive Owner" },
  };
}

function replyRow(n: number, feedbackN: number, created: number, deleted: Date | null) {
  return {
    id: uuid("e", n),
    feedbackId: uuid("f", feedbackN),
    authorId: uuid("b", 2),
    body: `Reply ${n}`,
    contentVersion: 1,
    editedAt: null,
    createdAt: new Date(base - 120_000 + created),
    author: { name: "Rita Replier" },
    deletedAt: deleted,
    deletedBy: deleted === null ? null : { name: "Rita Replier" },
  } satisfies DeletedReplyRow;
}

const scenario = fc
  .array(deletedAt, { minLength: 1, maxLength: 8 })
  .chain((fbStates) =>
    fc.tuple(
      fc.constant(fbStates.map((d, n) => feedbackRow(n, d))),
      fc
        .array(
          fc.tuple(
            fc.integer({ min: 0, max: fbStates.length - 1 }),
            fc.integer({ min: 0, max: 3 }),
            deletedAt,
          ),
          { maxLength: 20 },
        )
        .map((specs) => specs.map(([f, c, d], n) => replyRow(n, f, c, d))),
    ),
  )
  .chain(([fbs, rs]) =>
    fc.tuple(
      fc.constant(fbs),
      fc.constant(rs),
      fc.shuffledSubarray(fbs, { minLength: fbs.length }),
      fc.shuffledSubarray(rs, { minLength: rs.length }),
    ),
  );

/** `DeletedFeedbackRow.deletedAt` is optional in the type; the rows here always set it. */
const deleted = <T extends { deletedAt?: Date | null }>(row: T) => row.deletedAt != null;

describe("Property 19: Deleted_View grouping", () => {
  it("groups deleted Feedback and lone deleted Replies, newest first", () => {
    fc.assert(
      fc.property(scenario, ([fbs, rs, shuffledFbs, shuffledRs]) => {
        const items = groupDeletedItems(fbs, rs);
        const fbById = new Map(fbs.map((f) => [f.id, f]));

        const topFeedback = items.flatMap((i) => (i.type === "Feedback" ? [i] : []));
        const topReplies = items.flatMap((i) => (i.type === "Reply" ? [i] : []));

        // Every deleted Feedback once, and nothing else of type Feedback.
        const expectedFb = fbs
          .filter(deleted)
          .map((f) => f.id)
          .sort();
        expect(topFeedback.map((i) => i.feedback.id).sort()).toEqual(expectedFb);

        // Each deleted Feedback nests exactly its non-deleted Replies.
        for (const entry of topFeedback) {
          const live = rs
            .filter((r) => r.feedbackId === entry.feedback.id && !deleted(r))
            .map((r) => r.id)
            .sort();
          expect(entry.replies.map((r) => r.id).sort()).toEqual(live);
        }

        // Every deleted Reply of a non-deleted Feedback once; none of a deleted Feedback.
        const expectedReplies = rs
          .filter((r) => deleted(r) && !deleted(fbById.get(r.feedbackId)!))
          .map((r) => r.id)
          .sort();
        expect(topReplies.map((i) => i.reply.id).sort()).toEqual(expectedReplies);
        for (const entry of topReplies) {
          const parent = fbById.get(rs.find((r) => r.id === entry.reply.id)!.feedbackId)!;
          expect(entry.feedbackTitle).toBe(parent.title);
          expect(entry.canonicalUrl).toBe(parent.page.canonicalUrl);
        }

        // Every top-level entry carries a deleted timestamp; newest first.
        const times = items.map((i) => Date.parse(i.deletedAt));
        for (const t of times) expect(Number.isNaN(t)).toBe(false);
        for (let i = 1; i < times.length; i++) {
          expect(times[i - 1]!).toBeGreaterThanOrEqual(times[i]!);
        }

        // Input order does not change the result.
        expect(groupDeletedItems(shuffledFbs, shuffledRs)).toEqual(items);
      }),
      { numRuns: 200 },
    );
  });
});
