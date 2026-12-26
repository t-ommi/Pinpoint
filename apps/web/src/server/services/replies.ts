// Reply service (design "Route handlers", Replies; Req 6.9, 19.2 to 19.4).
//
// The service reads and writes through a small `ReplyRepo` interface. Route handlers pass the
// Prisma implementation at the bottom of this file; tests pass in-memory implementations. The
// caller has already passed the Permission_Guard, including the check that the Feedback belongs
// to the path Project, so `actor` is an authorized Member_Of_Project.
import type { ReplyDTO } from "@pinpoint/shared";
import type { Prisma } from "@/generated/prisma/client";
import { appDb } from "../db-source";
import type { DbSource } from "../db-source";

// ---------------------------------------------------------------------------------------------
// Repository interface

/** A stored Reply with the fields its DTO needs. */
export type ReplyRow = {
  id: string;
  feedbackId: string;
  authorId: string;
  body: string;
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

export interface ReplyRepo {
  /** Every Reply of the Feedback. The Prisma implementation orders `(createdAt, id)` ascending. */
  listReplies(feedbackId: string): Promise<ReplyRow[]>;
  createReply(record: NewReplyRecord): Promise<ReplyRow>;
}

/** The authorized caller: the principal's User ID. */
export type ReplyActor = { userId: string };

/** What the service reads from a create request. Any other key, such as `authorId`, is unused. */
export type CreateReplyRequest = { body: string };

// ---------------------------------------------------------------------------------------------
// Pure ordering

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

// ---------------------------------------------------------------------------------------------
// Service functions

export function toReplyDTO(row: ReplyRow): ReplyDTO {
  return {
    id: row.id,
    feedbackId: row.feedbackId,
    authorId: row.authorId,
    authorName: row.author.name,
    body: row.body,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Every Reply of the Feedback in thread order (Req 19.4). */
export async function listReplies(repo: ReplyRepo, feedbackId: string): Promise<ReplyDTO[]> {
  const rows = await repo.listReplies(feedbackId);
  return orderThread(rows).map(toReplyDTO);
}

/**
 * Creates a Reply with the already-trimmed body, the principal as author and `now` (the server
 * time of the request) as creation timestamp (Req 6.9, 19.2).
 */
export async function createReply(
  repo: ReplyRepo,
  actor: ReplyActor,
  feedbackId: string,
  input: CreateReplyRequest,
  now: Date,
): Promise<ReplyDTO> {
  // Built field by field, so no request key other than `body` reaches the repository.
  const row = await repo.createReply({
    feedbackId,
    authorId: actor.userId,
    body: input.body,
    createdAt: now,
  });
  return toReplyDTO(row);
}

// ---------------------------------------------------------------------------------------------
// Prisma implementation

const replySelect = {
  id: true,
  feedbackId: true,
  authorId: true,
  body: true,
  createdAt: true,
  author: { select: { name: true } },
} as const satisfies Prisma.ReplySelect;

/** The Prisma repository on the client from `db`; database tests pass a test client. */
export function createPrismaReplyRepo(db: DbSource): ReplyRepo {
  return {
    async listReplies(feedbackId) {
      const prisma = await db();
      return prisma.reply.findMany({
        where: { feedbackId },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: replySelect,
      });
    },
    async createReply(record) {
      const prisma = await db();
      return prisma.reply.create({ data: record, select: replySelect });
    },
  };
}

export const prismaReplyRepo: ReplyRepo = createPrismaReplyRepo(appDb);
