// Reply service (design "Route handlers", Replies; Req 6.9, 19.2 to 19.4; feedback-improvements
// Req 10, 12.1, 14).
//
// The service reads and writes through a small `ReplyRepo` interface. Route handlers pass the
// Prisma implementation at the bottom of this file; tests pass in-memory implementations. The
// caller has already passed the Permission_Guard, including the check that the Feedback belongs
// to the path Project and, for edits and deletions, the Item_Author and Owner rules, so `actor`
// is an authorized Member_Of_Project.
//
// Every read returns Visible_Replies only: the Reply and its Feedback both have no deleted
// timestamp (Req 13.6, 14.6). Deleted_Items are read by the deleted items service instead.
import type { ReplyDTO } from "@pinpoint/shared";
import type { Prisma } from "@/generated/prisma/client";
import { appDb } from "../db-source";
import type { DbSource } from "../db-source";
import { NotFound, ProjectArchived } from "../errors";

// ---------------------------------------------------------------------------------------------
// Repository interface

/** A stored Reply with the fields its DTO needs. */
export type ReplyRow = {
  id: string;
  feedbackId: string;
  authorId: string;
  body: string;
  contentVersion: number;
  editedAt: Date | null;
  createdAt: Date;
  author: { name: string };
};

/** The record the service asks the repository to insert. */
export type NewReplyRecord = {
  feedbackId: string;
  authorId: string;
  body: string;
  createdAt: Date;
};

/** A Revision of a Reply: its body at one Content_Version (Req 12.1, 10.5). */
export type NewReplyRevisionRecord = {
  replyId: string;
  version: number;
  body: string;
  editorId: string;
  savedAt: Date;
};

/**
 * A conditional Content_Edit: applies only while the Reply is a Visible_Reply of `feedbackId`
 * with Content_Version `expectedVersion`, and sets `contentVersion` to `expectedVersion + 1`.
 */
export type ReplyContentUpdate = {
  feedbackId: string;
  replyId: string;
  expectedVersion: number;
  body: string;
  editedAt: Date;
};

/** Writes available inside one database transaction. */
export interface ReplyWriter {
  createReply(record: NewReplyRecord): Promise<ReplyRow>;
  /** The updated Reply, or null when no row matched the conditions of `ReplyContentUpdate`. */
  updateReplyContent(update: ReplyContentUpdate): Promise<ReplyRow | null>;
  createRevision(record: NewReplyRevisionRecord): Promise<void>;
}

export interface ReplyRepo {
  /**
   * Every Visible_Reply of the Feedback, none when the Feedback is deleted. The Prisma
   * implementation orders `(createdAt, id)` ascending.
   */
  listReplies(feedbackId: string): Promise<ReplyRow[]>;
  /** The Visible_Reply `replyId` of the Feedback, or null. */
  findReply(feedbackId: string, replyId: string): Promise<ReplyRow | null>;
  /** Runs `fn` in one database transaction: all of its writes are saved or none. */
  transaction<T>(fn: (tx: ReplyWriter) => Promise<T>): Promise<T>;
  /**
   * Sets the deleted timestamp and deleting User of the Visible_Reply `replyId` of the Feedback.
   * Returns false when no row matched (already deleted, deleted Feedback or no such Reply).
   */
  softDeleteReply(
    feedbackId: string,
    replyId: string,
    deletedById: string,
    at: Date,
  ): Promise<boolean>;
}

/** The authorized caller: the principal's User ID. */
export type ReplyActor = { userId: string };

/** The authorized caller of an edit or deletion, with the path Project's archived state. */
export type ReplyWriteActor = ReplyActor & { archived: boolean };

/** What the service reads from a create request. Any other key, such as `authorId`, is unused. */
export type CreateReplyRequest = { body: string };

/** What the service reads from an edit request (`EditReplyInput`). */
export type EditReplyRequest = { body: string; expectedVersion: number };

/**
 * The outcome of an edit. `conflict` carries the current Reply, which the route returns with
 * 409 `version_conflict` (Req 10.8, design "Error Handling").
 */
export type EditReplyResult =
  | { kind: "updated"; reply: ReplyDTO }
  | { kind: "unchanged"; reply: ReplyDTO }
  | { kind: "conflict"; current: ReplyDTO };

// ---------------------------------------------------------------------------------------------
// Pure ordering and edit decision

function timeOf(value: Date | string): number {
  return value instanceof Date ? value.getTime() : Date.parse(value);
}

/**
 * Thread order (Req 19.1, 19.4): creation time ascending, then ID ascending for equal times.
 * IDs compare by code unit, which for lowercase UUID strings matches PostgreSQL `uuid` order.
 * Returns a new array; the input is not changed.
 */
export function orderThread<T extends { createdAt: Date | string; id: string }>(
  replies: readonly T[],
): T[] {
  return [...replies].sort((a, b) => {
    const byTime = timeOf(a.createdAt) - timeOf(b.createdAt);
    if (byTime !== 0) return byTime;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/**
 * What an edit with the trimmed `body` does to the current Reply. A stale `expectedVersion` is a
 * conflict even when the body is unchanged (Req 10.8); otherwise an equal body is a no-op
 * (Req 10.6) and any other body is an update (Req 10.5).
 */
export function decideReplyEdit(
  current: { body: string; contentVersion: number },
  body: string,
  expectedVersion: number,
): "conflict" | "noop" | "update" {
  if (current.contentVersion !== expectedVersion) return "conflict";
  if (current.body === body) return "noop";
  return "update";
}

// ---------------------------------------------------------------------------------------------
// Service functions

export function toReplyDTO(row: ReplyRow): ReplyDTO {
  return {
    id: row.id,
    feedbackId: row.feedbackId,
    authorId: row.authorId,
    authorName: row.author.name,
    body: row.body,
    contentVersion: row.contentVersion,
    editedAt: row.editedAt === null ? null : row.editedAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}

/** Every Visible_Reply of the Feedback in thread order (Req 19.4, 14.6). */
export async function listReplies(repo: ReplyRepo, feedbackId: string): Promise<ReplyDTO[]> {
  const rows = await repo.listReplies(feedbackId);
  return orderThread(rows).map(toReplyDTO);
}

/**
 * Creates a Reply with the already-trimmed body, the principal as author and `now` (the server
 * time of the request) as creation timestamp (Req 6.9, 19.2), and its Revision 1 with the same
 * body, author and time, in one transaction (Req 12.1).
 */
export async function createReply(
  repo: ReplyRepo,
  actor: ReplyActor,
  feedbackId: string,
  input: CreateReplyRequest,
  now: Date,
): Promise<ReplyDTO> {
  const row = await repo.transaction(async (tx) => {
    // Built field by field, so no request key other than `body` reaches the repository.
    const created = await tx.createReply({
      feedbackId,
      authorId: actor.userId,
      body: input.body,
      createdAt: now,
    });
    await tx.createRevision({
      replyId: created.id,
      version: 1,
      body: created.body,
      editorId: actor.userId,
      savedAt: created.createdAt,
    });
    return created;
  });
  return toReplyDTO(row);
}

/**
 * Saves a Content_Edit of a Reply (Req 10.5, 10.6, 10.8, 10.10, 14.9). The body is trimmed. An
 * archived Project gives 409 `project_archived`; a Reply that is not a Visible_Reply of the
 * Feedback gives the Not_Found_Response. The body, the Content_Version increase, `editedAt = now`
 * and the new Revision are written in one transaction, by an UPDATE conditional on the expected
 * Content_Version, so of two concurrent edits with the same version exactly one is saved.
 */
export async function editReply(
  repo: ReplyRepo,
  actor: ReplyWriteActor,
  feedbackId: string,
  replyId: string,
  input: EditReplyRequest,
  now: Date,
): Promise<EditReplyResult> {
  if (actor.archived) throw new ProjectArchived();
  const body = input.body.trim();
  const current = await repo.findReply(feedbackId, replyId);
  if (current === null) throw new NotFound();

  const decision = decideReplyEdit(current, body, input.expectedVersion);
  if (decision === "conflict") return { kind: "conflict", current: toReplyDTO(current) };
  if (decision === "noop") return { kind: "unchanged", reply: toReplyDTO(current) };

  const updated = await repo.transaction(async (tx) => {
    const row = await tx.updateReplyContent({
      feedbackId,
      replyId,
      expectedVersion: input.expectedVersion,
      body,
      editedAt: now,
    });
    if (row === null) return null;
    await tx.createRevision({
      replyId: row.id,
      version: row.contentVersion,
      body: row.body,
      editorId: actor.userId,
      savedAt: now,
    });
    return row;
  });
  if (updated !== null) return { kind: "updated", reply: toReplyDTO(updated) };

  // The Reply changed or was deleted between the read and the conditional write.
  const latest = await repo.findReply(feedbackId, replyId);
  if (latest === null) throw new NotFound();
  return { kind: "conflict", current: toReplyDTO(latest) };
}

/**
 * Soft-deletes a Visible_Reply (Req 14.3, 14.5, 14.9): sets its deleted timestamp to `now` and
 * records `actor` as the deleting User, keeping the Reply and its Revisions stored. An archived
 * Project gives 409 `project_archived`; a Reply that is already deleted, whose Feedback is
 * deleted, or that does not exist gives the Not_Found_Response.
 */
export async function deleteReply(
  repo: ReplyRepo,
  actor: ReplyWriteActor,
  feedbackId: string,
  replyId: string,
  now: Date,
): Promise<void> {
  if (actor.archived) throw new ProjectArchived();
  const deleted = await repo.softDeleteReply(feedbackId, replyId, actor.userId, now);
  if (!deleted) throw new NotFound();
}

// ---------------------------------------------------------------------------------------------
// Prisma implementation

const replySelect = {
  id: true,
  feedbackId: true,
  authorId: true,
  body: true,
  contentVersion: true,
  editedAt: true,
  createdAt: true,
  author: { select: { name: true } },
} as const satisfies Prisma.ReplySelect;

/** A Visible_Reply: neither the Reply nor its Feedback is a Deleted_Item. */
const visibleReply = {
  deletedAt: null,
  feedback: { deletedAt: null },
} as const satisfies Prisma.ReplyWhereInput;

function prismaWriter(tx: Prisma.TransactionClient): ReplyWriter {
  return {
    createReply: (record) => tx.reply.create({ data: record, select: replySelect }),
    async updateReplyContent(update) {
      const { count } = await tx.reply.updateMany({
        where: {
          id: update.replyId,
          feedbackId: update.feedbackId,
          contentVersion: update.expectedVersion,
          ...visibleReply,
        },
        data: { body: update.body, contentVersion: { increment: 1 }, editedAt: update.editedAt },
      });
      if (count === 0) return null;
      return tx.reply.findUniqueOrThrow({ where: { id: update.replyId }, select: replySelect });
    },
    async createRevision(record) {
      await tx.revision.create({ data: record, select: { id: true } });
    },
  };
}

/** The Prisma repository on the client from `db`; database tests pass a test client. */
export function createPrismaReplyRepo(db: DbSource): ReplyRepo {
  return {
    async listReplies(feedbackId) {
      const prisma = await db();
      return prisma.reply.findMany({
        where: { feedbackId, ...visibleReply },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: replySelect,
      });
    },
    async findReply(feedbackId, replyId) {
      const prisma = await db();
      return prisma.reply.findFirst({
        where: { id: replyId, feedbackId, ...visibleReply },
        select: replySelect,
      });
    },
    async transaction(fn) {
      const prisma = await db();
      return prisma.$transaction((tx) => fn(prismaWriter(tx)));
    },
    async softDeleteReply(feedbackId, replyId, deletedById, at) {
      const prisma = await db();
      const { count } = await prisma.reply.updateMany({
        where: { id: replyId, feedbackId, ...visibleReply },
        data: { deletedAt: at, deletedById },
      });
      return count === 1;
    },
  };
}

export const prismaReplyRepo: ReplyRepo = createPrismaReplyRepo(appDb);
