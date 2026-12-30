// Deleted items service for the Deleted_View (design "services/deleted.ts"; Req 15.1, 15.8).
//
// The service reads through a small `DeletedRepo` interface. Route handlers pass the Prisma
// implementation at the bottom of this file; tests pass in-memory implementations. The caller
// has already passed the Permission_Guard for `deleted.view` (Owner only, Req 15.2), so this
// file does no access checks.
//
// The list holds two kinds of entry, in `(deletedAt desc, id desc)` order:
// - a deleted Feedback, with its non-deleted Replies nested under it (Req 15.8);
// - a Reply deleted on its own, that is a deleted Reply whose Feedback is not deleted.
// A deleted Reply of a deleted Feedback is in neither form: the Feedback entry stands for it.
import type { DeletedItemDTO, ListResponse } from "@pinpoint/shared";
import type { Prisma } from "@/generated/prisma/client";
import { decodeCursor, encodeCursor } from "../cursor";
import type { CursorOptions, CursorPosition } from "../cursor";
import { appDb } from "../db-source";
import type { DbSource } from "../db-source";
import { ValidationFailed } from "../errors";
import { toFeedbackDTO } from "./feedback";
import type { FeedbackRow } from "./feedback";
import { orderThread, toReplyDTO } from "./replies";
import type { ReplyRow } from "./replies";

/** Most entries in one page of the Deleted_View list (Req 15.1). */
export const DELETED_PAGE_SIZE = 50;

// ---------------------------------------------------------------------------------------------
// Repository interface

/** A Feedback in any deletion state, with the name of its deleting User when deleted. */
export type DeletedFeedbackRow = FeedbackRow & { deletedBy?: { name: string } | null };

/** A Reply in any deletion state, with the name of its deleting User when deleted. */
export type DeletedReplyRow = ReplyRow & {
  deletedAt: Date | null;
  deletedBy?: { name: string } | null;
};

/** One top-level entry of the list as the `UNION ALL` query returns it. */
export type DeletedRef = { kind: "Feedback" | "Reply"; id: string; deletedAt: Date };

export interface DeletedRepo {
  /**
   * The Project's deleted Feedback and its deleted Replies whose Feedback is not deleted, in
   * `(deletedAt desc, id desc)` order, strictly after `after` when given, at most `limit`.
   */
  listDeletedRefs(
    projectId: string,
    after: CursorPosition | null,
    limit: number,
  ): Promise<DeletedRef[]>;
  /** The Project's Feedback with these IDs, in any deletion state. */
  findFeedback(projectId: string, ids: readonly string[]): Promise<DeletedFeedbackRow[]>;
  /** The Project's Replies with these IDs, in any deletion state. */
  findReplies(projectId: string, ids: readonly string[]): Promise<DeletedReplyRow[]>;
  /** The non-deleted Replies of these Feedback, in any order. */
  listLiveReplies(feedbackIds: readonly string[]): Promise<DeletedReplyRow[]>;
}

// ---------------------------------------------------------------------------------------------
// Pure grouping

const deletedByName = (row: { deletedBy?: { name: string } | null }): string =>
  row.deletedBy?.name ?? "Unknown";

const isDeleted = (row: { deletedAt?: Date | null }): row is { deletedAt: Date } =>
  row.deletedAt !== undefined && row.deletedAt !== null;

/**
 * Groups Feedback and Replies into Deleted_View entries (Req 15.1, 15.8, design Property 19):
 * - every deleted Feedback once, with its non-deleted Replies in thread order;
 * - every deleted Reply whose Feedback is given and not deleted, once, with that Feedback's
 *   title and Canonical_URL;
 * - no non-deleted item and no Reply of a deleted Feedback at top level.
 * A Reply whose Feedback is not in `feedback` is skipped, since its Feedback state is unknown.
 * Entries are ordered by deleted timestamp newest first, then by ID descending. Inputs may
 * repeat an item; it is listed once.
 */
export function groupDeletedItems(
  feedback: readonly DeletedFeedbackRow[],
  replies: readonly DeletedReplyRow[],
): DeletedItemDTO[] {
  const feedbackById = new Map(feedback.map((row) => [row.id, row]));
  const repliesById = new Map(replies.map((row) => [row.id, row]));

  const liveByFeedback = new Map<string, DeletedReplyRow[]>();
  for (const reply of repliesById.values()) {
    if (isDeleted(reply)) continue;
    const list = liveByFeedback.get(reply.feedbackId) ?? [];
    list.push(reply);
    liveByFeedback.set(reply.feedbackId, list);
  }

  const entries: { at: number; id: string; dto: DeletedItemDTO }[] = [];
  for (const row of feedbackById.values()) {
    if (!isDeleted(row)) continue;
    const deletedAt = row.deletedAt.toISOString();
    const name = deletedByName(row);
    entries.push({
      at: row.deletedAt.getTime(),
      id: row.id,
      dto: {
        type: "Feedback",
        deletedAt,
        deletedByName: name,
        canonicalUrl: row.page.canonicalUrl,
        // A Deleted_Item is read-only, so its DTO has no viewer (canEditMarkup false).
        feedback: { ...toFeedbackDTO(row, null), deletedAt, deletedByName: name },
        replies: orderThread(liveByFeedback.get(row.id) ?? []).map(toReplyDTO),
      },
    });
  }
  for (const reply of repliesById.values()) {
    if (!isDeleted(reply)) continue;
    const parent = feedbackById.get(reply.feedbackId);
    if (parent === undefined || isDeleted(parent)) continue;
    entries.push({
      at: reply.deletedAt.getTime(),
      id: reply.id,
      dto: {
        type: "Reply",
        deletedAt: reply.deletedAt.toISOString(),
        deletedByName: deletedByName(reply),
        canonicalUrl: parent.page.canonicalUrl,
        reply: toReplyDTO(reply),
        feedbackTitle: parent.title,
      },
    });
  }

  entries.sort((a, b) => b.at - a.at || (a.id > b.id ? -1 : a.id < b.id ? 1 : 0));
  return entries.map((entry) => entry.dto);
}

// ---------------------------------------------------------------------------------------------
// Service function

/**
 * One page of the Project's Deleted_Items (Req 15.1, 15.8) with a `nextCursor` that is absent
 * on the last page. The cursor is the list cursor of `cursor.ts`; its `createdAt` claim holds
 * the deleted timestamp of the last entry. A cursor not issued for this Project is a 400 naming
 * `cursor`.
 */
export async function listDeleted(
  repo: DeletedRepo,
  projectId: string,
  cursor: string | undefined,
  options: CursorOptions = {},
): Promise<ListResponse<DeletedItemDTO>> {
  let after: CursorPosition | null = null;
  if (cursor !== undefined) {
    const decoded = decodeCursor(cursor, projectId, options);
    if (!decoded.ok) throw new ValidationFailed(["cursor"]);
    after = decoded.value;
  }

  // One extra row tells whether another page exists.
  const refs = await repo.listDeletedRefs(projectId, after, DELETED_PAGE_SIZE + 1);
  const pageRefs = refs.slice(0, DELETED_PAGE_SIZE);
  const feedbackIds = pageRefs.filter((r) => r.kind === "Feedback").map((r) => r.id);
  const replyIds = pageRefs.filter((r) => r.kind === "Reply").map((r) => r.id);

  const [deletedReplies, liveReplies] = await Promise.all([
    replyIds.length > 0 ? repo.findReplies(projectId, replyIds) : Promise.resolve([]),
    feedbackIds.length > 0 ? repo.listLiveReplies(feedbackIds) : Promise.resolve([]),
  ]);
  const parentIds = deletedReplies.map((r) => r.feedbackId);
  const allFeedbackIds = [...new Set([...feedbackIds, ...parentIds])];
  const feedback =
    allFeedbackIds.length > 0 ? await repo.findFeedback(projectId, allFeedbackIds) : [];

  // Keep only this page's entries, so an item that changed between the queries cannot appear
  // on two pages.
  const pageIds = new Set(pageRefs.map((r) => r.id));
  const items = groupDeletedItems(feedback, [...deletedReplies, ...liveReplies]).filter((item) =>
    pageIds.has(item.type === "Feedback" ? item.feedback.id : item.reply.id),
  );

  const last = pageRefs[pageRefs.length - 1];
  if (refs.length <= DELETED_PAGE_SIZE || last === undefined) return { items };
  return {
    items,
    nextCursor: encodeCursor({ pid: projectId, createdAt: last.deletedAt, id: last.id }, options),
  };
}

// ---------------------------------------------------------------------------------------------
// Prisma implementation

const feedbackSelect = {
  id: true,
  pageId: true,
  authorId: true,
  title: true,
  body: true,
  category: true,
  status: true,
  priority: true,
  anchor: true,
  environment: true,
  pinNumber: true,
  contentVersion: true,
  editedAt: true,
  createdAt: true,
  resolvedAt: true,
  deletedAt: true,
  deletedById: true,
  area: true,
  groupItems: true,
  markupVersion: true,
  markupEditedAt: true,
  page: { select: { projectId: true, canonicalUrl: true } },
  author: { select: { name: true } },
  deletedBy: { select: { name: true } },
} as const satisfies Prisma.FeedbackSelect;

const replySelect = {
  id: true,
  feedbackId: true,
  authorId: true,
  body: true,
  contentVersion: true,
  editedAt: true,
  createdAt: true,
  deletedAt: true,
  author: { select: { name: true } },
  deletedBy: { select: { name: true } },
} as const satisfies Prisma.ReplySelect;

type RefRow = { kind: string; id: string; deletedAt: Date };

/** The Prisma repository on the client from `db`; database tests pass a test client. */
export function createPrismaDeletedRepo(db: DbSource): DeletedRepo {
  return {
    async listDeletedRefs(projectId, after, limit) {
      const prisma = await db();
      // Stored timestamps are UTC wall times in `timestamp(3)`, so the ISO string cast to
      // `timestamp(3)` compares exactly. Both IDs are UUIDs, so `id desc` breaks ties across kinds.
      const afterAt = after === null ? null : after.createdAt.toISOString();
      const afterId = after === null ? null : after.id;
      const rows = await prisma.$queryRaw<RefRow[]>`
        SELECT d.kind, d.id::text AS id, d."deletedAt"
        FROM (
          SELECT 'Feedback' AS kind, f.id, f."deletedAt"
          FROM "Feedback" f
          JOIN "Page" p ON p.id = f."pageId"
          WHERE p."projectId" = ${projectId}::uuid AND f."deletedAt" IS NOT NULL
          UNION ALL
          SELECT 'Reply' AS kind, r.id, r."deletedAt"
          FROM "Reply" r
          JOIN "Feedback" f ON f.id = r."feedbackId"
          JOIN "Page" p ON p.id = f."pageId"
          WHERE p."projectId" = ${projectId}::uuid
            AND r."deletedAt" IS NOT NULL
            AND f."deletedAt" IS NULL
        ) d
        WHERE ${afterAt}::timestamp(3) IS NULL
           OR (d."deletedAt", d.id) < (${afterAt}::timestamp(3), ${afterId}::uuid)
        ORDER BY d."deletedAt" DESC, d.id DESC
        LIMIT ${limit}::int`;
      return rows.map((row) => ({
        kind: row.kind === "Feedback" ? "Feedback" : "Reply",
        id: row.id,
        deletedAt: row.deletedAt,
      }));
    },
    async findFeedback(projectId, ids) {
      const prisma = await db();
      return prisma.feedback.findMany({
        where: { id: { in: [...ids] }, page: { projectId } },
        select: feedbackSelect,
      });
    },
    async findReplies(projectId, ids) {
      const prisma = await db();
      return prisma.reply.findMany({
        where: { id: { in: [...ids] }, feedback: { page: { projectId } } },
        select: replySelect,
      });
    },
    async listLiveReplies(feedbackIds) {
      const prisma = await db();
      return prisma.reply.findMany({
        where: { feedbackId: { in: [...feedbackIds] }, deletedAt: null },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: replySelect,
      });
    },
  };
}

export const prismaDeletedRepo: DeletedRepo = createPrismaDeletedRepo(appDb);
