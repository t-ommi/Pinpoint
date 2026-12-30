// In-memory `ReplyRepo` for service and route tests. Rows are kept in insertion order (not
// thread order), so the service's own ordering is what tests observe. Every record passed to
// `createReply` is recorded so tests can assert what reached the repository. Transactions apply
// all their writes or none.
import { randomUUID } from "node:crypto";
import type {
  NewReplyRecord,
  NewReplyRevisionRecord,
  ReplyContentUpdate,
  ReplyRepo,
  ReplyRow,
  ReplyWriter,
} from "@/server/services/replies";

/** A stored Reply; absent deletion fields mean the Reply is not deleted. */
export type MemoryReply = ReplyRow & { deletedAt?: Date | null; deletedById?: string | null };

export type MemoryReplyRepo = ReplyRepo & {
  replies: MemoryReply[];
  /** Every record passed to `createReply`, including ones in rolled-back transactions. */
  created: NewReplyRecord[];
  /** Committed Revision records. */
  revisions: NewReplyRevisionRecord[];
  /** IDs of Feedback that are Deleted_Items; their Replies are not Visible_Replies. */
  deletedFeedbackIds: Set<string>;
  /** Every `updateReplyContent` call, including ones that matched no row. */
  updates: ReplyContentUpdate[];
  /** Errors to throw from the next `createRevision` calls, in order. */
  revisionFailures: unknown[];
};

/**
 * `feedbackIds` are the Feedback that exist (a Reply to any other ID fails like a foreign key);
 * `users` maps User IDs to names; `newId` gives the ID of each created Reply.
 */
export function memoryReplyRepo(
  feedbackIds: string[],
  users: Record<string, string> = {},
  newId: () => string = randomUUID,
): MemoryReplyRepo {
  const isVisible = (r: MemoryReply) =>
    (r.deletedAt ?? null) === null && !repo.deletedFeedbackIds.has(r.feedbackId);
  const visible = (rows: MemoryReply[], feedbackId: string, replyId: string) =>
    rows.findIndex((r) => r.id === replyId && r.feedbackId === feedbackId && isVisible(r));
  // Rows handed out are copies without deletion fields, like the Prisma select.
  const toRow = ({ deletedAt: _d, deletedById: _b, ...row }: MemoryReply): ReplyRow => ({ ...row });

  const repo: MemoryReplyRepo = {
    replies: [],
    created: [],
    revisions: [],
    deletedFeedbackIds: new Set(),
    updates: [],
    revisionFailures: [],

    async listReplies(feedbackId) {
      return repo.replies.filter((r) => r.feedbackId === feedbackId && isVisible(r)).map(toRow);
    },

    async findReply(feedbackId, replyId) {
      const row = repo.replies[visible(repo.replies, feedbackId, replyId)];
      return row === undefined ? null : toRow(row);
    },

    async transaction<T>(fn: (tx: ReplyWriter) => Promise<T>): Promise<T> {
      // Transactions run one at a time, like row locks taken by the conditional UPDATE.
      const previous = queue;
      let release!: () => void;
      queue = new Promise<void>((resolve) => (release = resolve));
      await previous;
      try {
        return await runTransaction(fn);
      } finally {
        release();
      }
    },

    async softDeleteReply(feedbackId, replyId, deletedById, at) {
      const index = visible(repo.replies, feedbackId, replyId);
      const row = repo.replies[index];
      if (row === undefined) return false;
      repo.replies[index] = { ...row, deletedAt: at, deletedById };
      return true;
    },
  };

  let queue: Promise<void> = Promise.resolve();

  async function runTransaction<T>(fn: (tx: ReplyWriter) => Promise<T>): Promise<T> {
    // Writes go to copies that replace the stored arrays only when `fn` succeeds.
    {
      const replies = [...repo.replies];
      const revisions = [...repo.revisions];
      const writer: ReplyWriter = {
        async createReply(record) {
          repo.created.push(record);
          if (!feedbackIds.includes(record.feedbackId)) throw new Error("foreign key: feedback");
          const row: MemoryReply = {
            id: newId(),
            feedbackId: record.feedbackId,
            authorId: record.authorId,
            body: record.body,
            contentVersion: 1,
            editedAt: null,
            createdAt: record.createdAt,
            author: { name: users[record.authorId] ?? "Unknown" },
            deletedAt: null,
            deletedById: null,
          };
          replies.push(row);
          return toRow(row);
        },
        async updateReplyContent(update) {
          repo.updates.push(update);
          const index = visible(replies, update.feedbackId, update.replyId);
          const row = replies[index];
          if (row === undefined || row.contentVersion !== update.expectedVersion) return null;
          const next: MemoryReply = {
            ...row,
            body: update.body,
            contentVersion: row.contentVersion + 1,
            editedAt: update.editedAt,
          };
          replies[index] = next;
          return toRow(next);
        },
        async createRevision(record) {
          const failure = repo.revisionFailures.shift();
          if (failure !== undefined) throw failure;
          if (!replies.some((r) => r.id === record.replyId)) throw new Error("foreign key: reply");
          // The database unique index on (replyId, version).
          if (revisions.some((v) => v.replyId === record.replyId && v.version === record.version)) {
            throw Object.assign(new Error("unique: replyId, version"), { code: "P2002" });
          }
          revisions.push(record);
        },
      };
      const result = await fn(writer);
      repo.replies = replies;
      repo.revisions = revisions;
      return result;
    }
  }

  return repo;
}
