// In-memory `FeedbackRepo` for service and route tests. Transactions apply all their writes or
// none, and every call is recorded so tests can assert what reached the repository.
import { randomUUID } from "node:crypto";
import { fromDbCategory, fromDbStatus } from "@/server/enum-map";
import { selectFeedbackPage } from "@/server/services/feedback";
import type {
  FeedbackRepo,
  FeedbackRow,
  FeedbackWriter,
  NewFeedbackRecord,
} from "@/server/services/feedback";

export type MemoryProject = { id: string; baseUrl: string; allowedOrigins: string[] };
export type MemoryPage = { id: string; projectId: string; canonicalUrl: string };

export type MemoryFeedbackRepo = FeedbackRepo & {
  pages: MemoryPage[];
  feedback: FeedbackRow[];
  /** Every record passed to `createFeedback`, including ones in rolled-back transactions. */
  created: NewFeedbackRecord[];
  transactions: number;
  /** Errors to throw from the next `upsertPage` calls, in order. */
  upsertFailures: unknown[];
  /** Reply count per Feedback ID, read by `findFeedback`; missing IDs count 0. */
  replyCounts: Record<string, number>;
};

export function memoryFeedbackRepo(
  projects: MemoryProject[],
  users: Record<string, string> = {},
  clock: () => Date = () => new Date(),
): MemoryFeedbackRepo {
  const repo: MemoryFeedbackRepo = {
    pages: [],
    feedback: [],
    created: [],
    transactions: 0,
    upsertFailures: [],
    replyCounts: {},

    async readProjectOrigins(projectId) {
      const project = projects.find((p) => p.id === projectId);
      return project
        ? { baseUrl: project.baseUrl, allowedOrigins: [...project.allowedOrigins] }
        : null;
    },

    async transaction<T>(fn: (tx: FeedbackWriter) => Promise<T>): Promise<T> {
      repo.transactions += 1;
      const pages = [...repo.pages];
      const feedback = [...repo.feedback];
      const writer: FeedbackWriter = {
        async upsertPage(projectId, canonicalUrl) {
          const failure = repo.upsertFailures.shift();
          if (failure !== undefined) throw failure;
          let page = pages.find(
            (p) => p.projectId === projectId && p.canonicalUrl === canonicalUrl,
          );
          if (!page) {
            page = { id: randomUUID(), projectId, canonicalUrl };
            pages.push(page);
          }
          return { id: page.id };
        },
        async createFeedback(record) {
          repo.created.push(record);
          const page = pages.find((p) => p.id === record.pageId);
          if (!page) throw new Error("foreign key: page");
          const row: FeedbackRow = {
            id: randomUUID(),
            pageId: record.pageId,
            authorId: record.authorId,
            title: record.title,
            body: record.body,
            category: record.category,
            status: record.status,
            anchor: record.anchor,
            createdAt: clock(),
            resolvedAt: record.resolvedAt,
            page: { projectId: page.projectId, canonicalUrl: page.canonicalUrl },
            author: { name: users[record.authorId] ?? "Unknown" },
          };
          feedback.push(row);
          return row;
        },
      };
      const result = await fn(writer);
      repo.pages = pages;
      repo.feedback = feedback;
      return result;
    },

    async listPageFeedback(projectId, canonicalUrl, limit) {
      return repo.feedback
        .filter((f) => f.page.projectId === projectId && f.page.canonicalUrl === canonicalUrl)
        .sort(
          (a, b) =>
            a.createdAt.getTime() - b.createdAt.getTime() ||
            (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
        )
        .slice(0, limit);
    },

    async pageInProject(projectId, pageId) {
      return repo.pages.some((p) => p.id === pageId && p.projectId === projectId);
    },

    async listFeedback(projectId, filter, after, limit) {
      const views = repo.feedback
        .filter((f) => f.page.projectId === projectId)
        .map((row) => ({
          row,
          id: row.id,
          createdAt: row.createdAt,
          pageId: row.pageId,
          authorId: row.authorId,
          status: fromDbStatus(row.status),
          category: fromDbCategory(row.category),
        }));
      return selectFeedbackPage(views, filter, after, limit).map((v) => v.row);
    },

    async findFeedback(projectId, feedbackId) {
      const row = repo.feedback.find((f) => f.id === feedbackId && f.page.projectId === projectId);
      return row ? { ...row, replyCount: repo.replyCounts[row.id] ?? 0 } : null;
    },
  };
  return repo;
}
