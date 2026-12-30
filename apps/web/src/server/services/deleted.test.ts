// Unit tests for the deleted items service (Req 15.1, 15.8).
import { describe, expect, it } from "vitest";
import { encodeCursor } from "../cursor";
import type { CursorPosition } from "../cursor";
import { ValidationFailed } from "../errors";
import {
  DELETED_PAGE_SIZE,
  groupDeletedItems,
  listDeleted,
  type DeletedFeedbackRow,
  type DeletedRef,
  type DeletedReplyRow,
  type DeletedRepo,
} from "./deleted";

const projectId = "00000000-0000-4000-8000-000000000001";
const otherProjectId = "00000000-0000-4000-8000-000000000002";
const secret = "deleted-test-secret";
const options = { secret };

/** A lowercase UUID whose last group is `n`, so IDs sort by `n`. */
const uuid = (prefix: string, n: number) =>
  `${prefix}0000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute));

function feedback(
  n: number,
  deletedMinute: number | null,
  deletedBy: string | null = "Olive Owner",
): DeletedFeedbackRow {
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
    pinNumber: n,
    contentVersion: 1,
    editedAt: null,
    createdAt: at(0),
    resolvedAt: null,
    area: null,
    groupItems: null,
    markupVersion: 1,
    markupEditedAt: null,
    deletedAt: deletedMinute === null ? null : at(deletedMinute),
    deletedById: deletedMinute === null ? null : uuid("c", 1),
    page: { projectId, canonicalUrl: "https://site.test/pricing" },
    author: { name: "Ada Author" },
    deletedBy: deletedMinute === null || deletedBy === null ? null : { name: deletedBy },
  };
}

function reply(
  n: number,
  feedbackN: number,
  deletedMinute: number | null,
  createdMinute = n,
): DeletedReplyRow {
  return {
    id: uuid("e", n),
    feedbackId: uuid("f", feedbackN),
    authorId: uuid("b", 2),
    body: `Reply ${n}`,
    contentVersion: 1,
    editedAt: null,
    createdAt: at(createdMinute),
    author: { name: "Rita Replier" },
    deletedAt: deletedMinute === null ? null : at(deletedMinute),
    deletedBy: deletedMinute === null ? null : { name: "Rita Replier" },
  };
}

const entryId = (item: ReturnType<typeof groupDeletedItems>[number]) =>
  item.type === "Feedback" ? item.feedback.id : item.reply.id;

describe("groupDeletedItems", () => {
  it("nests the non-deleted Replies of a deleted Feedback in thread order", () => {
    const items = groupDeletedItems(
      [feedback(1, 10)],
      [reply(3, 1, null, 5), reply(2, 1, null, 2), reply(4, 1, 8)],
    );
    expect(items).toHaveLength(1);
    const [entry] = items;
    if (entry?.type !== "Feedback") throw new Error("expected a Feedback entry");
    expect(entry.deletedAt).toBe(at(10).toISOString());
    expect(entry.deletedByName).toBe("Olive Owner");
    expect(entry.canonicalUrl).toBe("https://site.test/pricing");
    expect(entry.feedback.title).toBe("Feedback 1");
    expect(entry.feedback.deletedAt).toBe(at(10).toISOString());
    expect(entry.replies.map((r) => r.body)).toEqual(["Reply 2", "Reply 3"]);
  });

  it("lists a Reply deleted on its own with its Feedback title and Canonical_URL", () => {
    const items = groupDeletedItems([feedback(1, null)], [reply(2, 1, 7), reply(3, 1, null)]);
    expect(items).toEqual([
      expect.objectContaining({
        type: "Reply",
        deletedAt: at(7).toISOString(),
        deletedByName: "Rita Replier",
        canonicalUrl: "https://site.test/pricing",
        feedbackTitle: "Feedback 1",
        reply: expect.objectContaining({ id: uuid("e", 2), body: "Reply 2" }),
      }),
    ]);
  });

  it("lists no non-deleted item, no Reply of a deleted Feedback and no Reply of unknown Feedback", () => {
    const items = groupDeletedItems(
      [feedback(1, null), feedback(2, 4)],
      [reply(3, 2, 3), reply(4, 1, null), reply(5, 9, 6)],
    );
    expect(items.map(entryId)).toEqual([uuid("f", 2)]);
  });

  it("orders entries by deleted timestamp newest first, then ID descending, and lists repeats once", () => {
    const items = groupDeletedItems(
      [feedback(1, 5), feedback(2, 9), feedback(3, null), feedback(4, 5), feedback(2, 9)],
      [reply(6, 3, 7), reply(7, 3, 5), reply(6, 3, 7)],
    );
    expect(items.map(entryId)).toEqual([
      uuid("f", 2),
      uuid("e", 6),
      uuid("f", 4),
      uuid("f", 1),
      uuid("e", 7),
    ]);
  });

  it("names the deleting User Unknown when the name is missing", () => {
    const [entry] = groupDeletedItems([feedback(1, 2, null)], []);
    expect(entry?.deletedByName).toBe("Unknown");
  });
});

/** An in-memory repository with the semantics documented on `DeletedRepo`. */
function memoryRepo(allFeedback: DeletedFeedbackRow[], allReplies: DeletedReplyRow[]): DeletedRepo {
  const feedbackOf = (id: string) => allFeedback.find((f) => f.id === id);
  const before = (ref: DeletedRef, after: CursorPosition) =>
    ref.deletedAt.getTime() < after.createdAt.getTime() ||
    (ref.deletedAt.getTime() === after.createdAt.getTime() && ref.id < after.id);
  return {
    async listDeletedRefs(pid, after, limit) {
      const refs: DeletedRef[] = [
        ...allFeedback
          .filter((f) => f.page.projectId === pid && f.deletedAt)
          .map((f) => ({ kind: "Feedback" as const, id: f.id, deletedAt: f.deletedAt as Date })),
        ...allReplies
          .filter((r) => {
            const parent = feedbackOf(r.feedbackId);
            return r.deletedAt && parent?.page.projectId === pid && !parent.deletedAt;
          })
          .map((r) => ({ kind: "Reply" as const, id: r.id, deletedAt: r.deletedAt as Date })),
      ];
      return refs
        .filter((ref) => after === null || before(ref, after))
        .sort((a, b) => b.deletedAt.getTime() - a.deletedAt.getTime() || (a.id > b.id ? -1 : 1))
        .slice(0, limit);
    },
    async findFeedback(pid, ids) {
      return allFeedback.filter((f) => ids.includes(f.id) && f.page.projectId === pid);
    },
    async findReplies(pid, ids) {
      return allReplies.filter(
        (r) => ids.includes(r.id) && feedbackOf(r.feedbackId)?.page.projectId === pid,
      );
    },
    async listLiveReplies(feedbackIds) {
      return allReplies.filter((r) => feedbackIds.includes(r.feedbackId) && !r.deletedAt);
    },
  };
}

describe("listDeleted", () => {
  it("returns grouped entries for one page without a cursor when all fit", async () => {
    const repo = memoryRepo(
      [feedback(1, 10), feedback(2, null)],
      [reply(3, 1, null), reply(4, 2, 12), reply(5, 1, 11)],
    );
    const result = await listDeleted(repo, projectId, undefined, options);
    expect(result.nextCursor).toBeUndefined();
    expect(result.items.map((i) => i.type)).toEqual(["Reply", "Feedback"]);
    const fb = result.items[1];
    if (fb?.type !== "Feedback") throw new Error("expected a Feedback entry");
    expect(fb.replies.map((r) => r.id)).toEqual([uuid("e", 3)]);
  });

  it("pages through every entry once with the cursor, newest first", async () => {
    const total = DELETED_PAGE_SIZE + 7;
    const parents = [feedback(1, null)];
    const deletedFeedback = Array.from({ length: 40 }, (_, i) => feedback(i + 10, i % 13));
    const replies = Array.from({ length: total - 40 }, (_, i) => reply(i + 100, 1, i % 11));
    const repo = memoryRepo([...parents, ...deletedFeedback], replies);

    const first = await listDeleted(repo, projectId, undefined, options);
    expect(first.items).toHaveLength(DELETED_PAGE_SIZE);
    expect(first.nextCursor).toBeDefined();
    const second = await listDeleted(repo, projectId, first.nextCursor, options);
    expect(second.items).toHaveLength(total - DELETED_PAGE_SIZE);
    expect(second.nextCursor).toBeUndefined();

    const all = [...first.items, ...second.items];
    expect(new Set(all.map(entryId)).size).toBe(total);
    const times = all.map((i) => Date.parse(i.deletedAt));
    expect(times).toEqual([...times].sort((a, b) => b - a));
  });

  it("rejects a tampered cursor or one issued for another Project with a 400 naming cursor", async () => {
    const repo = memoryRepo([feedback(1, 1)], []);
    const foreign = encodeCursor(
      { pid: otherProjectId, createdAt: at(1), id: uuid("f", 1) },
      options,
    );
    for (const cursor of ["not-a-cursor", foreign]) {
      const error = await listDeleted(repo, projectId, cursor, options).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ValidationFailed);
      expect((error as ValidationFailed).fields).toEqual(["cursor"]);
    }
  });
});
