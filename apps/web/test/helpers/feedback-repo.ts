// In-memory `FeedbackRepo` for service and route tests. Transactions apply all their writes or
// none, and every call is recorded so tests can assert what reached the repository.
import { randomUUID } from "node:crypto";
import { fromDbCategory, fromDbPriority, fromDbStatus } from "@/server/enum-map";
import type { DbStatus } from "@/server/enum-map";
import type { ItemReader } from "@/server/guard";
import { selectFeedbackPage, writesMarkup } from "@/server/services/feedback";
import type {
  FeedbackContentUpdate,
  FeedbackRepo,
  FeedbackRevisionRecord,
  FeedbackRow,
  FeedbackUpdate,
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
  /** Errors to throw from the next `nextPinNumber` calls, in order. */
  pinNumberFailures: unknown[];
  /** Committed Revision records. */
  revisions: FeedbackRevisionRecord[];
  /** Every `updateContent` call, including ones in rolled-back transactions or matching no row. */
  contentUpdates: {
    feedbackId: string;
    expectedVersion: number;
    update: FeedbackContentUpdate;
  }[];
  /** Reply count per Feedback ID, read by `findFeedback`; missing IDs count 0. */
  replyCounts: Record<string, number>;
  /** Every `updateFeedback` call, including ones that matched no row. */
  updates: {
    feedbackId: string;
    expectedStatus: DbStatus | null;
    update: FeedbackUpdate;
    /** Present only when the call had a non-null expected Markup_Version. */
    expectedMarkupVersion?: number;
  }[];
  /** Every `softDeleteFeedback` call, including ones that matched no row. */
  deletions: { feedbackId: string; deletedById: string; at: Date }[];
};

/** True for a Deleted_Item; rows without `deletedAt` are visible. */
const isDeleted = (row: FeedbackRow): boolean =>
  row.deletedAt !== undefined && row.deletedAt !== null;

/**
 * `RouteDeps.readItem` over the repo's stored Feedback, as `createPrismaItemReader` reads it:
 * the Feedback of the path Project, deleted or not. Reply items are not stored here, so a Reply
 * read returns null.
 */
export function memoryFeedbackItemReader(repo: MemoryFeedbackRepo): ItemReader {
  return async (projectId, kind, ids) => {
    if (kind !== "feedback") return null;
    const row = repo.feedback.find(
      (f) => f.id === ids.feedbackId && f.page.projectId === projectId,
    );
    return row === undefined ? null : { authorId: row.authorId, deletedAt: row.deletedAt ?? null };
  };
}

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
    pinNumberFailures: [],
    revisions: [],
    contentUpdates: [],
    replyCounts: {},
    updates: [],
    deletions: [],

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
      const revisions = [...repo.revisions];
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
          // The database unique index on (pageId, pinNumber).
          if (
            feedback.some((f) => f.pageId === record.pageId && f.pinNumber === record.pinNumber)
          ) {
            throw Object.assign(new Error("unique: pageId, pinNumber"), { code: "P2002" });
          }
          const row: FeedbackRow = {
            id: randomUUID(),
            pageId: record.pageId,
            authorId: record.authorId,
            title: record.title,
            body: record.body,
            category: record.category,
            status: record.status,
            priority: record.priority,
            anchor: record.anchor,
            environment: record.environment,
            pinNumber: record.pinNumber,
            contentVersion: 1,
            editedAt: null,
            createdAt: clock(),
            resolvedAt: record.resolvedAt,
            // The given Markup, or the column defaults of the annotation-tools migration.
            area: record.area ?? null,
            groupItems: record.groupItems ?? null,
            markupVersion: 1,
            markupEditedAt: null,
            page: { projectId: page.projectId, canonicalUrl: page.canonicalUrl },
            author: { name: users[record.authorId] ?? "Unknown" },
          };
          feedback.push(row);
          return row;
        },
        async nextPinNumber(pageId) {
          const failure = repo.pinNumberFailures.shift();
          if (failure !== undefined) throw failure;
          const pins = feedback.filter((f) => f.pageId === pageId).map((f) => f.pinNumber);
          return Math.max(0, ...pins) + 1;
        },
        async createRevision(record) {
          if (!feedback.some((f) => f.id === record.feedbackId)) {
            throw new Error("foreign key: feedback");
          }
          // The database unique index on (feedbackId, version).
          if (
            revisions.some(
              (r) => r.feedbackId === record.feedbackId && r.version === record.version,
            )
          ) {
            throw Object.assign(new Error("unique: feedbackId, version"), { code: "P2002" });
          }
          revisions.push(record);
        },
        async updateContent(projectId, feedbackId, expectedVersion, update) {
          repo.contentUpdates.push({ feedbackId, expectedVersion, update });
          const index = feedback.findIndex(
            (f) =>
              f.id === feedbackId &&
              f.page.projectId === projectId &&
              f.contentVersion === expectedVersion &&
              !isDeleted(f),
          );
          const row = feedback[index];
          if (row === undefined) return null;
          // Replaced, not mutated, so a rolled-back transaction leaves the stored row intact.
          const next: FeedbackRow = { ...row, ...update };
          feedback[index] = next;
          return next;
        },
      };
      const result = await fn(writer);
      repo.pages = pages;
      repo.feedback = feedback;
      repo.revisions = revisions;
      return result;
    },

    async listPageFeedback(projectId, canonicalUrl, limit) {
      return repo.feedback
        .filter(
          (f) =>
            f.page.projectId === projectId && f.page.canonicalUrl === canonicalUrl && !isDeleted(f),
        )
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
          priority: fromDbPriority(row.priority),
          deletedAt: row.deletedAt ?? null,
        }));
      // `selectFeedbackPage` drops Deleted_Items through `matchesFeedbackFilter`.
      return selectFeedbackPage(views, filter, after, limit).map((v) => v.row);
    },

    async findFeedback(projectId, feedbackId, options) {
      const row = repo.feedback.find(
        (f) =>
          f.id === feedbackId &&
          f.page.projectId === projectId &&
          (options?.includeDeleted === true || !isDeleted(f)),
      );
      if (!row) return null;
      const deletedBy =
        row.deletedById !== undefined && row.deletedById !== null
          ? { name: users[row.deletedById] ?? "Unknown" }
          : null;
      // `replyCounts` holds the Visible_Reply count the database query would return.
      return { ...row, replyCount: repo.replyCounts[row.id] ?? 0, deletedBy };
    },

    async softDeleteFeedback(projectId, feedbackId, deletedById, at) {
      repo.deletions.push({ feedbackId, deletedById, at });
      const index = repo.feedback.findIndex(
        (f) => f.id === feedbackId && f.page.projectId === projectId && !isDeleted(f),
      );
      const row = repo.feedback[index];
      if (row === undefined) return false;
      repo.feedback[index] = { ...row, deletedAt: at, deletedById };
      return true;
    },

    async updateFeedback(projectId, feedbackId, expectedStatus, update, expectedMarkupVersion) {
      const version = expectedMarkupVersion ?? null;
      // `expectedMarkupVersion` is recorded only when given, so mvp call records keep their shape.
      repo.updates.push({
        feedbackId,
        expectedStatus,
        update,
        ...(version !== null ? { expectedMarkupVersion: version } : {}),
      });
      // The same conditions as the `WHERE` of the Prisma `updateMany`.
      const index = repo.feedback.findIndex(
        (f) =>
          f.id === feedbackId &&
          f.page.projectId === projectId &&
          !isDeleted(f) &&
          (expectedStatus === null || f.status === expectedStatus) &&
          (version === null || f.markupVersion === version),
      );
      const row = repo.feedback[index];
      if (row === undefined) return null;
      const next: FeedbackRow = { ...row };
      if (update.status !== undefined) {
        next.status = update.status.status;
        next.resolvedAt = update.status.resolvedAt;
      }
      if (update.priority !== undefined) next.priority = update.priority;
      if (update.anchor !== undefined) next.anchor = update.anchor;
      // The Prisma repository's Markup rules: the Anchor carries its Area (null when absent),
      // and any Markup write increases the Markup_Version.
      if (update.anchor !== undefined || update.area !== undefined) next.area = update.area ?? null;
      if (update.groupItems !== undefined) next.groupItems = update.groupItems;
      if (update.markupEditedAt !== undefined) next.markupEditedAt = update.markupEditedAt;
      if (writesMarkup(update)) next.markupVersion = row.markupVersion + 1;
      // The database CHECK constraint: resolved timestamp set exactly when Resolved (Req 20.4).
      if ((next.status === "RESOLVED") !== (next.resolvedAt !== null)) {
        throw new Error("check constraint: resolved_at");
      }
      repo.feedback[index] = next;
      return next;
    },
  };
  return repo;
}
