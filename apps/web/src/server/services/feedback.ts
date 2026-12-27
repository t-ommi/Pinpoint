// Feedback service (design "Feedback creation transaction"; Req 6.9, 7.9, 7.10, 14.7, 14.8,
// 17.1 to 17.3, 17.7).
//
// The service reads and writes through a small `FeedbackRepo` interface. Route handlers pass the
// Prisma implementation at the bottom of this file; tests pass in-memory implementations. The
// caller has already passed the Permission_Guard, so `actor` is an authorized Member_Of_Project.
import {
  CreateFeedbackInput,
  PERMISSIONS,
  isOriginAllowed,
  normalizePageUrl,
  originOf,
  parseAnchorValue,
} from "@pinpoint/shared";
import type {
  Anchor,
  Category,
  EnvironmentSnapshot,
  FeedbackDTO,
  ListResponse,
  Operation,
  Role,
  SelectablePriority,
  Status,
} from "@pinpoint/shared";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { decodeCursor, encodeCursor } from "../cursor";
import type { CursorOptions, CursorPosition } from "../cursor";
import { appDb } from "../db-source";
import type { DbSource } from "../db-source";
import {
  fromDbCategory,
  fromDbPriority,
  fromDbStatus,
  toDbCategory,
  toDbPriority,
  toDbStatus,
} from "../enum-map";
import type { DbCategory, DbPriority, DbStatus } from "../enum-map";
import {
  InvalidAnchorError,
  InvalidPageUrlError,
  NotFound,
  PageOriginNotAllowed,
  StatusConflict,
  ValidationFailed,
} from "../errors";

/** Most Feedback returned for one Page in `pageUrl` mode (design: requirement gap 2). */
export const MAX_PAGE_FEEDBACK = 500;

/**
 * Body schema for `POST /feedback`: `CreateFeedbackInput` with `anchor` left unvalidated, so the
 * service checks the page URL, its origin and then the Anchor in the design order and reports an
 * invalid Anchor as `invalid_anchor` (Req 14.8). Unknown keys still fail; author keys are dropped.
 */
export const CreateFeedbackBody = CreateFeedbackInput.in
  .extend({ anchor: z.unknown() })
  .transform(({ authorId: _authorId, author: _author, ...rest }) => rest);
export type CreateFeedbackBody = z.output<typeof CreateFeedbackBody>;

// ---------------------------------------------------------------------------------------------
// Repository interface

/** A stored Feedback with the fields its DTO needs. */
export type FeedbackRow = {
  id: string;
  pageId: string;
  authorId: string;
  title: string;
  body: string;
  category: DbCategory;
  status: DbStatus;
  priority: DbPriority;
  anchor: unknown;
  /** Environment_Snapshot as stored, or null (Req 2.6). */
  environment: unknown;
  pinNumber: number;
  contentVersion: number;
  editedAt: Date | null;
  createdAt: Date;
  resolvedAt: Date | null;
  page: { projectId: string; canonicalUrl: string };
  author: { name: string };
};

/** The record the service asks the repository to insert. */
export type NewFeedbackRecord = {
  pageId: string;
  authorId: string;
  title: string;
  body: string;
  category: DbCategory;
  status: "OPEN";
  resolvedAt: null;
  priority: DbPriority;
  anchor: Anchor;
  /** Null stores no Environment_Snapshot (Req 2.5). */
  environment: EnvironmentSnapshot | null;
  pinNumber: number;
};

/** Revision 1 of a new Feedback: its original content, edited by its author (Req 12.1). */
export type NewFeedbackRevisionRecord = {
  feedbackId: string;
  version: 1;
  title: string;
  body: string;
  category: DbCategory;
  editorId: string;
};

/** Writes available inside one database transaction. */
export interface FeedbackWriter {
  /** Finds or creates the Page for `(projectId, canonicalUrl)`. */
  upsertPage(projectId: string, canonicalUrl: string): Promise<{ id: string }>;
  /**
   * Locks the Page row until the transaction ends and returns the next Pin number on it:
   * `COALESCE(MAX(pinNumber), 0) + 1` over all its Feedback, Deleted_Items included (Req 13.8).
   */
  nextPinNumber(pageId: string): Promise<number>;
  createFeedback(record: NewFeedbackRecord): Promise<FeedbackRow>;
  createRevision(record: NewFeedbackRevisionRecord): Promise<void>;
}

export interface FeedbackRepo {
  readProjectOrigins(
    projectId: string,
  ): Promise<{ baseUrl: string; allowedOrigins: string[] } | null>;
  /** Runs `fn` in one transaction; a thrown error rolls every write back. */
  transaction<T>(fn: (tx: FeedbackWriter) => Promise<T>): Promise<T>;
  /** Feedback of the Page with this Canonical_URL, `(createdAt, id)` ascending, at most `limit`. */
  listPageFeedback(projectId: string, canonicalUrl: string, limit: number): Promise<FeedbackRow[]>;
  /** True when the Page exists and belongs to `projectId`. */
  pageInProject(projectId: string, pageId: string): Promise<boolean>;
  /**
   * Feedback across the Project's Pages matching every supplied `filter` value, ordered
   * `(createdAt desc, id desc)`, strictly after `after` when given, at most `limit`.
   */
  listFeedback(
    projectId: string,
    filter: FeedbackFilter,
    after: CursorPosition | null,
    limit: number,
  ): Promise<FeedbackRow[]>;
  /** The Feedback with its Reply count, or null when it is missing or in another Project. */
  findFeedback(projectId: string, feedbackId: string): Promise<FeedbackDetailRow | null>;
  /**
   * Writes `update` in one statement and returns the updated Feedback. When `expectedStatus` is
   * not null the write applies only while the stored Status still equals it. Returns null when
   * no row matched: missing, in another Project, or (with `expectedStatus`) changed concurrently.
   */
  updateFeedback(
    projectId: string,
    feedbackId: string,
    expectedStatus: DbStatus | null,
    update: FeedbackUpdate,
  ): Promise<FeedbackRow | null>;
}

/** Fields a `PATCH feedback` writes. Status and resolved timestamp are always written together. */
export type FeedbackUpdate = {
  status?: { status: DbStatus; resolvedAt: Date | null };
  anchor?: Anchor;
};

/** A stored Feedback with the number of its Replies. */
export type FeedbackDetailRow = FeedbackRow & { replyCount: number };

/** The authorized caller: the principal's User ID and the path Project. */
export type FeedbackActor = { userId: string; projectId: string };

/** What the service reads from a create request. Any other key, such as `authorId`, is unused. */
export type CreateFeedbackRequest = {
  pageUrl: string;
  title: string;
  body: string;
  category: Category;
  priority: SelectablePriority;
  anchor?: unknown;
  /** Already accepted by the Environment_Schema; absent stores none (Req 2.3, 2.5). */
  environment?: EnvironmentSnapshot | undefined;
};

// ---------------------------------------------------------------------------------------------
// Service functions

export function toFeedbackDTO(row: FeedbackRow): FeedbackDTO {
  return {
    id: row.id,
    projectId: row.page.projectId,
    pageId: row.pageId,
    canonicalUrl: row.page.canonicalUrl,
    authorId: row.authorId,
    authorName: row.author.name,
    title: row.title,
    body: row.body,
    category: fromDbCategory(row.category),
    status: fromDbStatus(row.status),
    priority: fromDbPriority(row.priority),
    anchor: row.anchor,
    environment: row.environment ?? null,
    pinNumber: row.pinNumber,
    contentVersion: row.contentVersion,
    editedAt: row.editedAt === null ? null : row.editedAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    resolvedAt: row.resolvedAt === null ? null : row.resolvedAt.toISOString(),
  };
}

/** True for a Prisma unique-constraint violation (`P2002`). */
export function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === "P2002";
}

/**
 * Creates Feedback with Status Open for the principal (Req 6.9, 17.1). Checks run in this order
 * and each failure writes nothing: invalid page URL (Req 7.10), page origin not allowed
 * (Req 7.9), invalid Anchor (Req 14.7, 14.8). The Page upsert, the Pin number, the Feedback with
 * its Priority and Environment_Snapshot (Req 2.3, 5.6) and its Revision 1 (Req 12.1) share one
 * transaction. The Pin number is read under a Page row lock, so concurrent creates on one Page
 * serialize; a unique violation, on `(pageId, pinNumber)` or from a repository whose
 * `upsertPage` can race, retries the whole transaction once.
 */
export async function createFeedback(
  repo: FeedbackRepo,
  actor: FeedbackActor,
  input: CreateFeedbackRequest,
): Promise<FeedbackDTO> {
  const canonical = normalizePageUrl(input.pageUrl);
  if (!canonical.ok) throw new InvalidPageUrlError();

  const project = await repo.readProjectOrigins(actor.projectId);
  if (project === null) throw new NotFound();
  if (!isOriginAllowed(originOf(canonical.value), project.baseUrl, project.allowedOrigins)) {
    throw new PageOriginNotAllowed();
  }

  const anchor = parseAnchorValue(input.anchor);
  if (!anchor.ok) throw new InvalidAnchorError();

  // Built field by field, so no request key other than these reaches the repository.
  const category = toDbCategory(input.category);
  const record = (pageId: string, pinNumber: number): NewFeedbackRecord => ({
    pageId,
    authorId: actor.userId,
    title: input.title,
    body: input.body,
    category,
    status: "OPEN",
    resolvedAt: null,
    priority: toDbPriority(input.priority),
    anchor: anchor.value,
    environment: input.environment ?? null,
    pinNumber,
  });
  const run = () =>
    repo.transaction(async (tx) => {
      const page = await tx.upsertPage(actor.projectId, canonical.value);
      const pinNumber = await tx.nextPinNumber(page.id);
      const row = await tx.createFeedback(record(page.id, pinNumber));
      await tx.createRevision({
        feedbackId: row.id,
        version: 1,
        title: input.title,
        body: input.body,
        category,
        editorId: actor.userId,
      });
      return row;
    });

  let row: FeedbackRow;
  try {
    row = await run();
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    row = await run();
  }
  return toFeedbackDTO(row);
}

/**
 * Every Feedback of the Page whose Canonical_URL matches `pageUrl`, oldest first, capped at
 * `MAX_PAGE_FEEDBACK` (Req 17.3). An unknown Page gives an empty list and creates nothing
 * (Req 17.7); an invalid URL is a 400 naming `pageUrl` (Req 17.8).
 */
export async function listPageFeedback(
  repo: FeedbackRepo,
  projectId: string,
  pageUrl: string,
): Promise<FeedbackDTO[]> {
  const canonical = normalizePageUrl(pageUrl);
  if (!canonical.ok) throw new ValidationFailed(["pageUrl"]);
  const rows = await repo.listPageFeedback(projectId, canonical.value, MAX_PAGE_FEEDBACK);
  return rows.map(toFeedbackDTO);
}

// ---------------------------------------------------------------------------------------------
// List mode (Req 17.4, 17.8, 21.1, 21.4, 21.5, 28.2)

/** Most Feedback in one list-mode page (Req 17.4, 21.1). */
export const FEEDBACK_PAGE_SIZE = 50;

/** List-mode filters; every supplied value must match (Req 21.1). */
export type FeedbackFilter = {
  status?: Status;
  category?: Category;
  authorId?: string;
  pageId?: string;
};

/** The Feedback fields the filters read. `FeedbackDTO` satisfies it. */
export type FilterableFeedback = {
  status: Status;
  category: Category;
  authorId: string;
  pageId: string;
};

/**
 * The filter predicate: true when `item` equals every supplied filter value. The Anchor is never
 * read, so Unlocated_Feedback matches like any other Feedback (Req 28.2). The Prisma query in
 * `feedbackFilterWhere` expresses the same conditions.
 */
export function matchesFeedbackFilter(item: FilterableFeedback, filter: FeedbackFilter): boolean {
  return (
    (filter.status === undefined || item.status === filter.status) &&
    (filter.category === undefined || item.category === filter.category) &&
    (filter.authorId === undefined || item.authorId === filter.authorId) &&
    (filter.pageId === undefined || item.pageId === filter.pageId)
  );
}

/** List order: creation time descending, then ID descending. Negative when `a` comes first. */
export function compareFeedbackDesc(a: CursorPosition, b: CursorPosition): number {
  const byTime = b.createdAt.getTime() - a.createdAt.getTime();
  if (byTime !== 0) return byTime;
  return a.id > b.id ? -1 : a.id < b.id ? 1 : 0;
}

/** True when `item` comes strictly after the cursor position in list order. */
export function isAfterCursor(item: CursorPosition, after: CursorPosition): boolean {
  return compareFeedbackDesc(after, item) < 0;
}

/**
 * The in-memory model of one list page: filter, sort, skip through `after`, take `limit`. The
 * test repository uses it; the Prisma repository does the same in SQL.
 */
export function selectFeedbackPage<T extends FilterableFeedback & CursorPosition>(
  items: readonly T[],
  filter: FeedbackFilter,
  after: CursorPosition | null,
  limit: number,
): T[] {
  return items
    .filter((item) => matchesFeedbackFilter(item, filter))
    .filter((item) => after === null || isAfterCursor(item, after))
    .sort(compareFeedbackDesc)
    .slice(0, limit);
}

/** List-mode query values, already validated by `FeedbackListQuery`. */
export type FeedbackListRequest = FeedbackFilter & { cursor?: string };

/**
 * One page of the Project's Feedback with a `nextCursor` that is absent on the last page
 * (Req 17.4). A cursor not issued for this Project is a 400 naming `cursor` (Req 17.8); a
 * `pageId` of another Project, or of no Page, is the Not_Found_Response (Req 21.5).
 */
export async function listProjectFeedback(
  repo: FeedbackRepo,
  projectId: string,
  request: FeedbackListRequest,
  options: CursorOptions = {},
): Promise<ListResponse<FeedbackDTO>> {
  let after: CursorPosition | null = null;
  if (request.cursor !== undefined) {
    const decoded = decodeCursor(request.cursor, projectId, options);
    if (!decoded.ok) throw new ValidationFailed(["cursor"]);
    after = decoded.value;
  }
  if (request.pageId !== undefined && !(await repo.pageInProject(projectId, request.pageId))) {
    throw new NotFound();
  }

  const filter: FeedbackFilter = {};
  if (request.status !== undefined) filter.status = request.status;
  if (request.category !== undefined) filter.category = request.category;
  if (request.authorId !== undefined) filter.authorId = request.authorId;
  if (request.pageId !== undefined) filter.pageId = request.pageId;

  // One extra row tells whether another page exists.
  const rows = await repo.listFeedback(projectId, filter, after, FEEDBACK_PAGE_SIZE + 1);
  const pageRows = rows.slice(0, FEEDBACK_PAGE_SIZE);
  const items = pageRows.map(toFeedbackDTO);
  const last = pageRows[pageRows.length - 1];
  if (rows.length <= FEEDBACK_PAGE_SIZE || last === undefined) return { items };
  return {
    items,
    nextCursor: encodeCursor({ pid: projectId, createdAt: last.createdAt, id: last.id }, options),
  };
}

/** The Feedback with author name and Reply count, or the Not_Found_Response (Req 17.5). */
export async function getFeedbackDetail(
  repo: FeedbackRepo,
  projectId: string,
  feedbackId: string,
): Promise<FeedbackDTO> {
  const row = await repo.findFeedback(projectId, feedbackId);
  if (row === null) throw new NotFound();
  return { ...toFeedbackDTO(row), replyCount: row.replyCount };
}

// ---------------------------------------------------------------------------------------------
// Status changes and reattach (Req 20.1 to 20.5, 20.7, 20.8, 28.5, 28.8)

/** The Status and resolved timestamp of one Feedback. */
export type StatusState = { status: Status; resolvedAt: Date | null };

/**
 * The Status transition (design "Status transition"). Keeps the invariant that the resolved
 * timestamp is non-null exactly when the Status is Resolved (Req 20.4):
 * - the same Status returns `current` unchanged (Req 20.8);
 * - Resolved sets the resolved timestamp to `now` (Req 20.2);
 * - any other Status clears it (Req 20.3).
 */
export function applyStatusChange(current: StatusState, next: Status, now: Date): StatusState {
  if (next === current.status) return current;
  if (next === "Resolved") return { status: next, resolvedAt: now };
  return { status: next, resolvedAt: null };
}

/** The `PATCH feedback` body fields that decide the operation. */
export type PatchFeedbackFields = { status?: Status | undefined; anchor?: unknown };

/**
 * The operation of a `PATCH feedback` body: a Status change when `status` is present, even with
 * an Anchor; otherwise a reattach (Req 20.5, 28.5).
 */
export function operationForPatch(body: PatchFeedbackFields): Operation {
  return body.status !== undefined ? "feedback.status" : "feedback.reattach";
}

/** Member when the body contains `status`, Reviewer when it contains only `anchor`. */
export function minRoleForPatch(body: PatchFeedbackFields): Role {
  return PERMISSIONS[operationForPatch(body)];
}

/**
 * Replaces the Anchor and keeps every other field: title, body, Category, Status, author,
 * creation and resolved timestamps (Req 28.5).
 */
export function applyReattach<T extends { anchor: unknown }>(
  feedback: T,
  anchor: Anchor,
): Omit<T, "anchor"> & { anchor: Anchor } {
  return { ...feedback, anchor };
}

/**
 * Applies a validated `PATCH feedback` body. The Anchor was already accepted by the
 * Anchor_Parser in `PatchFeedbackInput` (Req 28.8). A Status change is written with the expected
 * current Status in the `where`, so a concurrent change gives 409 and writes nothing. A request
 * that changes nothing returns the Feedback as stored (Req 20.8).
 */
export async function patchFeedback(
  repo: FeedbackRepo,
  projectId: string,
  feedbackId: string,
  input: PatchFeedbackFields & { anchor?: Anchor | undefined },
  now: Date,
): Promise<FeedbackDTO> {
  const current = await repo.findFeedback(projectId, feedbackId);
  if (current === null) throw new NotFound();
  const { replyCount: _replyCount, ...row } = current;

  const update: FeedbackUpdate = {};
  if (input.status !== undefined) {
    const before: StatusState = { status: fromDbStatus(row.status), resolvedAt: row.resolvedAt };
    const after = applyStatusChange(before, input.status, now);
    if (after.status !== before.status) {
      update.status = { status: toDbStatus(after.status), resolvedAt: after.resolvedAt };
    }
  }
  if (input.anchor !== undefined) update.anchor = applyReattach(row, input.anchor).anchor;
  if (update.status === undefined && update.anchor === undefined) return toFeedbackDTO(row);

  const expectedStatus = update.status !== undefined ? row.status : null;
  const updated = await repo.updateFeedback(projectId, feedbackId, expectedStatus, update);
  if (updated === null) throw expectedStatus !== null ? new StatusConflict() : new NotFound();
  return toFeedbackDTO(updated);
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
  page: { select: { projectId: true, canonicalUrl: true } },
  author: { select: { name: true } },
} as const satisfies Prisma.FeedbackSelect;

function prismaWriter(tx: Prisma.TransactionClient): FeedbackWriter {
  return {
    // `INSERT ... ON CONFLICT DO NOTHING`, then a read. A concurrent first write of the same Page
    // waits for the other transaction and then skips the insert, so no P2002 aborts the
    // surrounding transaction (the rate-limit transaction a retry could not recover from).
    // `page.upsert` here ran as SELECT then INSERT and raised P2002 under that race.
    upsertPage: async (projectId, canonicalUrl) => {
      await tx.page.createMany({ data: [{ projectId, canonicalUrl }], skipDuplicates: true });
      return tx.page.findUniqueOrThrow({
        where: { projectId_canonicalUrl: { projectId, canonicalUrl } },
        select: { id: true },
      });
    },
    // One statement: lock the Page row, then read the highest Pin number on it. A concurrent
    // create on the same Page waits here until this transaction commits.
    nextPinNumber: async (pageId) => {
      const rows = await tx.$queryRaw<{ next: number }[]>`
        SELECT COALESCE(
          (SELECT MAX(f."pinNumber") FROM "Feedback" f WHERE f."pageId" = p.id), 0
        ) + 1 AS next
        FROM "Page" p
        WHERE p.id = ${pageId}::uuid
        FOR UPDATE OF p`;
      const next = rows[0]?.next;
      if (next === undefined) throw new Error("Page not found for Pin number");
      return Number(next);
    },
    createFeedback: ({ environment, ...record }) =>
      tx.feedback.create({
        data: {
          ...record,
          anchor: record.anchor as Prisma.InputJsonObject,
          // An absent `environment` leaves the column NULL (Req 2.5).
          ...(environment !== null
            ? { environment: environment as unknown as Prisma.InputJsonObject }
            : {}),
        },
        select: feedbackSelect,
      }),
    createRevision: async (record) => {
      await tx.revision.create({ data: record, select: { id: true } });
    },
  };
}

/** The Prisma repository on the client from `db`; database tests pass a test client. */
export function createPrismaFeedbackRepo(db: DbSource): FeedbackRepo {
  return {
    async readProjectOrigins(projectId) {
      const prisma = await db();
      return prisma.project.findUnique({
        where: { id: projectId },
        select: { baseUrl: true, allowedOrigins: true },
      });
    },
    async transaction(fn) {
      const prisma = await db();
      return prisma.$transaction((tx) => fn(prismaWriter(tx)));
    },
    async listPageFeedback(projectId, canonicalUrl, limit) {
      const prisma = await db();
      return prisma.feedback.findMany({
        where: { page: { projectId, canonicalUrl } },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: limit,
        select: feedbackSelect,
      });
    },
    async pageInProject(projectId, pageId) {
      const prisma = await db();
      const page = await prisma.page.findFirst({
        where: { id: pageId, projectId },
        select: { id: true },
      });
      return page !== null;
    },
    async listFeedback(projectId, filter, after, limit) {
      const prisma = await db();
      return prisma.feedback.findMany({
        where: feedbackFilterWhere(projectId, filter, after),
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: limit,
        select: feedbackSelect,
      });
    },
    async findFeedback(projectId, feedbackId) {
      const prisma = await db();
      const row = await prisma.feedback.findFirst({
        where: { id: feedbackId, page: { projectId } },
        select: { ...feedbackSelect, _count: { select: { replies: true } } },
      });
      if (row === null) return null;
      const { _count, ...rest } = row;
      return { ...rest, replyCount: _count.replies };
    },
    async updateFeedback(projectId, feedbackId, expectedStatus, update) {
      const prisma = await db();
      const where: Prisma.FeedbackWhereInput = { id: feedbackId, page: { projectId } };
      if (expectedStatus !== null) where.status = expectedStatus;
      const data: Prisma.FeedbackUpdateManyMutationInput = {};
      if (update.status !== undefined) {
        data.status = update.status.status;
        data.resolvedAt = update.status.resolvedAt;
      }
      if (update.anchor !== undefined) data.anchor = update.anchor as Prisma.InputJsonObject;
      return prisma.$transaction(async (tx) => {
        const { count } = await tx.feedback.updateMany({ where, data });
        if (count === 0) return null;
        return tx.feedback.findFirst({ where: { id: feedbackId }, select: feedbackSelect });
      });
    },
  };
}

/** The SQL form of `matchesFeedbackFilter` plus the Project scope and the cursor position. */
export function feedbackFilterWhere(
  projectId: string,
  filter: FeedbackFilter,
  after: CursorPosition | null,
): Prisma.FeedbackWhereInput {
  const where: Prisma.FeedbackWhereInput = { page: { projectId } };
  if (filter.status !== undefined) where.status = toDbStatus(filter.status);
  if (filter.category !== undefined) where.category = toDbCategory(filter.category);
  if (filter.authorId !== undefined) where.authorId = filter.authorId;
  if (filter.pageId !== undefined) where.pageId = filter.pageId;
  if (after !== null) {
    where.OR = [
      { createdAt: { lt: after.createdAt } },
      { createdAt: after.createdAt, id: { lt: after.id } },
    ];
  }
  return where;
}

export const prismaFeedbackRepo: FeedbackRepo = createPrismaFeedbackRepo(appDb);
