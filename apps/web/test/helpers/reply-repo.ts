// In-memory `ReplyRepo` for service and route tests. Rows are kept in insertion order (not
// thread order), so the service's own ordering is what tests observe. Every record passed to
// `createReply` is recorded so tests can assert what reached the repository.
import { randomUUID } from "node:crypto";
import type { NewReplyRecord, ReplyRepo, ReplyRow } from "@/server/services/replies";

export type MemoryReplyRepo = ReplyRepo & {
  replies: ReplyRow[];
  created: NewReplyRecord[];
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
  const repo: MemoryReplyRepo = {
    replies: [],
    created: [],

    async listReplies(feedbackId) {
      return repo.replies.filter((r) => r.feedbackId === feedbackId);
    },

    async createReply(record) {
      repo.created.push(record);
      if (!feedbackIds.includes(record.feedbackId)) throw new Error("foreign key: feedback");
      const row: ReplyRow = {
        id: newId(),
        feedbackId: record.feedbackId,
        authorId: record.authorId,
        body: record.body,
        createdAt: record.createdAt,
        author: { name: users[record.authorId] ?? "Unknown" },
      };
      repo.replies.push(row);
      return row;
    },
  };
  return repo;
}
