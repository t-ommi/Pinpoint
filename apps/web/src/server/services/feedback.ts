// Feedback service (design "Feedback creation transaction"; Req 6.9, 7.9, 7.10, 14.7, 14.8,
// 17.1 to 17.3, 17.7).
//
// The service reads and writes through a small `FeedbackRepo` interface. Route handlers pass the
// Prisma implementation at the bottom of this file; tests pass in-memory implementations. The
// caller has already passed the Permission_Guard, so `actor` is an authorized Member_Of_Project.
import {
  CreateFeedbackInput,
  PERMISSIONS,
  canOnItem,
  isOriginAllowed,
  normalizePageUrl,
  originOf,
  parseAnchorValue,
} from "@pinpoint/shared";
import type {
  Anchor,
  Category,
  ContentEditInput,
  EnvironmentSnapshot,
  FeedbackDTO,
  ListResponse,
  Operation,
  Priority,
  Role,
  SelectablePriority,
  Status,
  TriagePatchInput,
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
  Forbidden,
  InvalidAnchorError,
  InvalidPageUrlError,
  NotFound,
  PageOriginNotAllowed,
  ProjectArchived,
  StatusConflict,
  ValidationFailed,
  VersionConflict,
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
  /**
   * Deleted timestamp; null or absent for a Visible_Feedback (Req 13.3). Optional so rows built
   * without it, as in older tests, count as visible.
   */
  deletedAt?: Date | null;
  /** The deleting User; set exactly when `deletedAt` is (Req 13.3). */
  deletedById?: string | null;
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

/** A Revision of a Feedback at any Content_Version (Req 9.7, 12.1). */
export type FeedbackRevisionRecord = Omit<NewFeedbackRevisionRecord, "version"> & {
  version: number;
};

/** The content a Content_Edit writes, with the new Content_Version and edited timestamp. */
export type FeedbackContentUpdate = {
  title: string;
  body: string;
  category: DbCategory;
  contentVersion: number;
  editedAt: Date;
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
  createRevision(record: FeedbackRevisionRecord): Promise<void>;
  /**
   * Writes `update` with `UPDATE ... WHERE id = ? AND contentVersion = expectedVersion` on a
   * Visible_Feedback of `projectId` and returns the updated Feedback, or null when no row
   * matched: missing, deleted, in another Project, or saved by another edit meanwhile.
   */
  updateContent(
    projectId: string,
    feedbackId: string,
    expectedVersion: number,
    update: FeedbackContentUpdate,
  ): Promise<FeedbackRow | null>;
}

export interface FeedbackRepo {
  readProjectOrigins(
    projectId: string,
  ): Promise<{ baseUrl: string; allowedOrigins: string[] } | null>;
  /** Runs `fn` in one transaction; a thrown error rolls every write back. */
  transaction<T>(fn: (tx: FeedbackWriter) => Promise<T>): Promise<T>;
  /**
   * Visible_Feedback of the Page with this Canonical_URL, `(createdAt, id)` ascending, at most
   * `limit`. Deleted_Items are excluded (Req 13.6).
   */
  listPageFeedback(projectId: string, canonicalUrl: string, limit: number): Promise<FeedbackRow[]>;
  /** True when the Page exists and belongs to `projectId`. */
  pageInProject(projectId: string, pageId: string): Promise<boolean>;
  /**
   * Visible_Feedback across the Project's Pages matching every supplied `filter` value, ordered
   * `(createdAt desc, id desc)`, strictly after `after` when given, at most `limit`.
   */
  listFeedback(
    projectId: string,
    filter: FeedbackFilter,
    after: CursorPosition | null,
    limit: number,
  ): Promise<FeedbackRow[]>;
  /**
   * The Feedback with its Visible_Reply count, or null when it is missing, in another Project or
   * a Deleted_Item. With `includeDeleted` a Deleted_Item is returned too, with its deleted
   * timestamp and deleting User name (the Owner read of Req 15.6).
   */
  findFeedback(
    projectId: string,
    feedbackId: string,
    options?: FindFeedbackOptions,
  ): Promise<FeedbackDetailRow | null>;
  /**
   * Writes `update` in one statement and returns the updated Feedback. When `expectedStatus` is
   * not null the write applies only while the stored Status still equals it. Returns null when
   * no row matched: missing, deleted, in another Project, or (with `expectedStatus`) changed
   * concurrently.
   */
  updateFeedback(
    projectId: string,
    feedbackId: string,
    expectedStatus: DbStatus | null,
    update: FeedbackUpdate,
  ): Promise<FeedbackRow | null>;
  /**
   * `UPDATE ... SET deletedAt = at, deletedById WHERE id = ? AND deletedAt IS NULL` on a
   * Feedback of `projectId`. Returns false when no row matched: missing, in another Project or
   * already deleted (Req 13.3, 13.5).
   */
  softDeleteFeedback(
    projectId: string,
    feedbackId: string,
    deletedById: string,
    at: Date,
  ): Promise<boolean>;
}

/** Options of `FeedbackRepo.findFeedback`. */
export type FindFeedbackOptions = {
  /** Also return a Deleted_Item; only for the Owner read of Req 15.6. */
  includeDeleted?: boolean;
};

/** Fields a `PATCH feedback` writes. Status and resolved timestamp are always written together. */
export type FeedbackUpdate = {
  status?: { status: DbStatus; resolvedAt: Date | null };
  /** A Priority change leaves Content_Version, editedAt and Revisions alone (Req 6.4). */
  priority?: DbPriority;
  anchor?: Anchor;
};

/**
 * A stored Feedback with the number of its Visible_Replies. `deletedBy` is the deleting User of
 * a Deleted_Item, read only with `includeDeleted`.
 */
export type FeedbackDetailRow = FeedbackRow & {
  replyCount: number;
  deletedBy?: { name: string } | null;
};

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
  /** Any Priority, including None (Req 7.1). */
  priority?: Priority;
};

/** The Feedback fields the filters read. `FeedbackDTO` satisfies it. */
export type FilterableFeedback = {
  status: Status;
  category: Category;
  authorId: string;
  pageId: string;
  priority: Priority;
  /** Non-null for a Deleted_Item, which never matches (Req 13.6). */
  deletedAt?: Date | string | null;
};

/**
 * The filter predicate: true when `item` is a Visible_Feedback (Req 13.6) and equals every
 * supplied filter value (Req 7.1). The Anchor is never read, so Unlocated_Feedback matches like
 * any other Feedback (Req 28.2). The Prisma query in `feedbackFilterWhere` expresses the same
 * conditions.
 */
export function matchesFeedbackFilter(item: FilterableFeedback, filter: FeedbackFilter): boolean {
  return (
    (item.deletedAt === undefined || item.deletedAt === null) &&
    (filter.status === undefined || item.status === filter.status) &&
    (filter.category === undefined || item.category === filter.category) &&
    (filter.authorId === undefined || item.authorId === filter.authorId) &&
    (filter.pageId === undefined || item.pageId === filter.pageId) &&
    (filter.priority === undefined || item.priority === filter.priority)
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
  if (request.priority !== undefined) filter.priority = request.priority;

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

/**
 * The Feedback with author name and Visible_Reply count, or the Not_Found_Response (Req 17.5).
 * A Deleted_Item is the Not_Found_Response (Req 13.6) unless `includeDeleted` is set, which the
 * route passes only for an Owner; the DTO then carries `deletedAt` and `deletedByName`
 * (Req 15.6).
 */
export async function getFeedbackDetail(
  repo: FeedbackRepo,
  projectId: string,
  feedbackId: string,
  options: FindFeedbackOptions = {},
): Promise<FeedbackDTO> {
  const row = await repo.findFeedback(
    projectId,
    feedbackId,
    options.includeDeleted === true ? { includeDeleted: true } : undefined,
  );
  if (row === null) throw new NotFound();
  const dto: FeedbackDTO = { ...toFeedbackDTO(row), replyCount: row.replyCount };
  if (row.deletedAt !== undefined && row.deletedAt !== null) {
    dto.deletedAt = row.deletedAt.toISOString();
    dto.deletedByName = row.deletedBy?.name ?? "Unknown";
  }
  return dto;
}

/** The caller of `deleteFeedback`: User ID and whether the path Project is archived. */
export type DeleteFeedbackActor = { userId: string; archived: boolean };

/**
 * Soft-deletes a Visible_Feedback (Req 13.3): sets its deleted timestamp to `now` and records
 * the caller as the deleting User, keeping the Feedback, its Replies and every Revision stored.
 * The route guard has already checked that the caller is the Item_Author or an Owner (Req 13.4).
 * Checks, in the guard order: a missing, foreign or already deleted Feedback is the
 * Not_Found_Response (Req 13.5); an archived Project is 409 `project_archived` (Req 13.11).
 * The write is `UPDATE ... WHERE deletedAt IS NULL`, so of two concurrent deletions one
 * succeeds and the other gets the Not_Found_Response.
 */
export async function deleteFeedback(
  repo: FeedbackRepo,
  projectId: string,
  feedbackId: string,
  actor: DeleteFeedbackActor,
  now: Date,
): Promise<void> {
  if (actor.archived) {
    if ((await repo.findFeedback(projectId, feedbackId)) === null) throw new NotFound();
    throw new ProjectArchived();
  }
  const deleted = await repo.softDeleteFeedback(projectId, feedbackId, actor.userId, now);
  if (!deleted) throw new NotFound();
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
export type PatchFeedbackFields = {
  status?: Status | undefined;
  priority?: SelectablePriority | undefined;
  anchor?: unknown;
  expectedVersion?: number | undefined;
};

/**
 * The Role-only operation the route guard checks for a `PATCH feedback` body: a Status change
 * when `status` is present, even with an Anchor or Priority (Req 20.5); a reattach when only an
 * Anchor, optionally with a Priority, is present (Req 28.5). A Content_Edit or a Priority-only
 * body needs only Membership here (`feedback.view`); `patchFeedback` then applies the
 * author-aware item rules `feedback.edit` and `feedback.priority` (Req 6.1, 6.2, 9.9).
 */
export function operationForPatch(body: PatchFeedbackFields): Operation {
  if (body.expectedVersion !== undefined) return "feedback.view";
  if (body.status !== undefined) return "feedback.status";
  if (body.anchor !== undefined) return "feedback.reattach";
  return "feedback.view";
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

/** The content fields of a Feedback that a Content_Edit replaces. */
export type FeedbackContent = {
  title: string;
  body: string;
  category: DbCategory;
  contentVersion: number;
};

/** A validated Content_Edit request: the new content and the Content_Version it was based on. */
export type ContentEdit = {
  title: string;
  body: string;
  category: Category;
  expectedVersion: number;
};

/** The Revision a Content_Edit stores, without its parent ID and editor. */
export type ContentRevision = {
  version: number;
  title: string;
  body: string;
  category: DbCategory;
};

export type ContentEditResult<T> =
  { kind: "noop" } | { kind: "conflict" } | { kind: "update"; row: T; revision: ContentRevision };

/**
 * The Content_Edit decision (design "services/feedback.ts"), pure:
 * - `conflict` when `expectedVersion` is not the stored Content_Version (Req 9.10), checked
 *   first so a stale client never gets a silent success;
 * - `noop` when title, body and Category equal the stored content (Req 9.8);
 * - otherwise `update`: the new content, Content_Version + 1 and `editedAt = now` (Req 9.7),
 *   with every other field of `row` kept (Req 9.16), and the Revision of the new content.
 */
export function applyContentEdit<T extends FeedbackContent & { editedAt: Date | null }>(
  row: T,
  edit: ContentEdit,
  now: Date,
): ContentEditResult<T> {
  if (edit.expectedVersion !== row.contentVersion) return { kind: "conflict" };
  const category = toDbCategory(edit.category);
  if (edit.title === row.title && edit.body === row.body && category === row.category) {
    return { kind: "noop" };
  }
  const version = row.contentVersion + 1;
  return {
    kind: "update",
    row: {
      ...row,
      title: edit.title,
      body: edit.body,
      category,
      contentVersion: version,
      editedAt: now,
    },
    revision: { version, title: edit.title, body: edit.body, category },
  };
}

/** The caller of `patchFeedback`: User ID, current Role and whether the Project is archived. */
export type PatchActor = { userId: string; role: Role; archived: boolean };

/** A validated `PATCH feedback` body: a triage patch or a Content_Edit. */
export type PatchFeedbackRequest = TriagePatchInput | ContentEditInput;

/**
 * Applies a validated `PATCH feedback` body (design "services/feedback.ts").
 *
 * The route guard has already checked Membership and, for `status` and `anchor`, the Role
 * (`operationForPatch`). Here the item rules that depend on authorship run against the stored
 * Feedback, in the guard order Not_Found_Response, 403, 409:
 * - a Content_Edit needs `feedback.edit`, so only the Item_Author, never another Owner (Req 9.9);
 * - a `priority` needs `feedback.priority`: Owner, Member or the Item_Author (Req 6.1, 6.2);
 * - either write on an archived Project is 409 `project_archived` (Req 13.11).
 * No write happens before every check passes.
 */
export async function patchFeedback(
  repo: FeedbackRepo,
  projectId: string,
  feedbackId: string,
  input: PatchFeedbackRequest,
  now: Date,
  actor: PatchActor,
): Promise<FeedbackDTO> {
  const current = await repo.findFeedback(projectId, feedbackId);
  if (current === null) throw new NotFound();
  const { replyCount: _replyCount, ...row } = current;
  const isAuthor = row.authorId === actor.userId;

  if ("expectedVersion" in input) {
    if (!canOnItem(actor.role, "feedback.edit", isAuthor)) throw new Forbidden();
    if (actor.archived) throw new ProjectArchived();
    return saveContentEdit(repo, projectId, row, input, now);
  }

  if (input.priority !== undefined) {
    if (!canOnItem(actor.role, "feedback.priority", isAuthor)) throw new Forbidden();
    if (actor.archived) throw new ProjectArchived();
  }
  return saveTriagePatch(repo, projectId, row, input, now);
}

/**
 * Writes a Content_Edit and its Revision in one transaction. The update is conditional on the
 * Content_Version read, so of two edits with the same `expectedVersion` exactly one saves; the
 * other gets 409 `version_conflict` with the Feedback as now stored (Req 9.10, 9.12).
 */
async function saveContentEdit(
  repo: FeedbackRepo,
  projectId: string,
  row: FeedbackRow,
  edit: ContentEdit,
  now: Date,
): Promise<FeedbackDTO> {
  const result = applyContentEdit(row, edit, now);
  if (result.kind === "noop") return toFeedbackDTO(row);
  if (result.kind === "update") {
    const next = result.row;
    const updated = await repo.transaction(async (tx) => {
      const saved = await tx.updateContent(projectId, row.id, row.contentVersion, {
        title: next.title,
        body: next.body,
        category: next.category,
        contentVersion: next.contentVersion,
        editedAt: now,
      });
      if (saved === null) return null;
      // Only the Item_Author can save a Content_Edit, so the author is the editor.
      await tx.createRevision({ feedbackId: row.id, editorId: row.authorId, ...result.revision });
      return saved;
    });
    if (updated !== null) return toFeedbackDTO(updated);
  }
  // Stale `expectedVersion`, or another edit won the conditional write.
  const latest = await repo.findFeedback(projectId, row.id);
  if (latest === null) throw new NotFound();
  const { replyCount: _replyCount, ...latestRow } = latest;
  throw new VersionConflict(toFeedbackDTO(latestRow));
}

/**
 * Writes the Status, Priority and Anchor of a triage patch. The Anchor was already accepted by
 * the Anchor_Parser in `PatchFeedbackInput` (Req 28.8). A Status change is written with the
 * expected current Status in the `where`, so a concurrent change gives 409 and writes nothing. A
 * request that changes nothing returns the Feedback as stored (Req 20.8). Content, Content_Version
 * and editedAt are never written here (Req 6.4).
 */
async function saveTriagePatch(
  repo: FeedbackRepo,
  projectId: string,
  row: FeedbackRow,
  input: TriagePatchInput,
  now: Date,
): Promise<FeedbackDTO> {
  const feedbackId = row.id;
  const update: FeedbackUpdate = {};
  if (input.status !== undefined) {
    const before: StatusState = { status: fromDbStatus(row.status), resolvedAt: row.resolvedAt };
    const after = applyStatusChange(before, input.status, now);
    if (after.status !== before.status) {
      update.status = { status: toDbStatus(after.status), resolvedAt: after.resolvedAt };
    }
  }
  if (input.priority !== undefined) {
    const priority = toDbPriority(input.priority);
    if (priority !== row.priority) update.priority = priority;
  }
  if (input.anchor !== undefined) update.anchor = applyReattach(row, input.anchor).anchor;
  if (update.status === undefined && update.priority === undefined && update.anchor === undefined) {
    return toFeedbackDTO(row);
  }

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
  deletedAt: true,
  deletedById: true,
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
    // Two statements: lock the Page row, then read the highest Pin number on it. A concurrent
    // create on the same Page waits at the lock until the other transaction commits. The read
    // must be a separate statement: under READ COMMITTED a subquery in the locking statement
    // keeps the snapshot taken before the wait and misses the other transaction's Feedback.
    nextPinNumber: async (pageId) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT p.id FROM "Page" p WHERE p.id = ${pageId}::uuid FOR UPDATE`;
      if (locked.length === 0) throw new Error("Page not found for Pin number");
      const rows = await tx.$queryRaw<{ next: number }[]>`
        SELECT COALESCE(MAX(f."pinNumber"), 0) + 1 AS next
        FROM "Feedback" f
        WHERE f."pageId" = ${pageId}::uuid`;
      return Number(rows[0]?.next ?? 1);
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
    // `UPDATE ... WHERE id = ? AND contentVersion = expected`: a concurrent edit that committed
    // first changed the Content_Version, so this one matches no row (Req 9.10).
    updateContent: async (projectId, feedbackId, expectedVersion, update) => {
      const { count } = await tx.feedback.updateMany({
        where: {
          id: feedbackId,
          page: { projectId },
          contentVersion: expectedVersion,
          deletedAt: null,
        },
        data: update,
      });
      if (count === 0) return null;
      return tx.feedback.findFirst({ where: { id: feedbackId }, select: feedbackSelect });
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
        where: { page: { projectId, canonicalUrl }, deletedAt: null },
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
    async findFeedback(projectId, feedbackId, options) {
      const prisma = await db();
      const where: Prisma.FeedbackWhereInput = { id: feedbackId, page: { projectId } };
      if (options?.includeDeleted !== true) where.deletedAt = null;
      const row = await prisma.feedback.findFirst({
        where,
        select: {
          ...feedbackSelect,
          deletedBy: { select: { name: true } },
          // Only Visible_Replies count (Req 14.6).
          _count: { select: { replies: { where: { deletedAt: null } } } },
        },
      });
      if (row === null) return null;
      const { _count, ...rest } = row;
      return { ...rest, replyCount: _count.replies };
    },
    async softDeleteFeedback(projectId, feedbackId, deletedById, at) {
      const prisma = await db();
      const { count } = await prisma.feedback.updateMany({
        where: { id: feedbackId, page: { projectId }, deletedAt: null },
        data: { deletedAt: at, deletedById },
      });
      return count === 1;
    },
    async updateFeedback(projectId, feedbackId, expectedStatus, update) {
      const prisma = await db();
      const where: Prisma.FeedbackWhereInput = {
        id: feedbackId,
        page: { projectId },
        deletedAt: null,
      };
      if (expectedStatus !== null) where.status = expectedStatus;
      const data: Prisma.FeedbackUpdateManyMutationInput = {};
      if (update.status !== undefined) {
        data.status = update.status.status;
        data.resolvedAt = update.status.resolvedAt;
      }
      if (update.priority !== undefined) data.priority = update.priority;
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
  // Deleted_Items are never listed (Req 13.6).
  const where: Prisma.FeedbackWhereInput = { page: { projectId }, deletedAt: null };
  if (filter.status !== undefined) where.status = toDbStatus(filter.status);
  if (filter.category !== undefined) where.category = toDbCategory(filter.category);
  if (filter.authorId !== undefined) where.authorId = filter.authorId;
  if (filter.pageId !== undefined) where.pageId = filter.pageId;
  if (filter.priority !== undefined) where.priority = toDbPriority(filter.priority);
  if (after !== null) {
    where.OR = [
      { createdAt: { lt: after.createdAt } },
      { createdAt: after.createdAt, id: { lt: after.id } },
    ];
  }
  return where;
}

export const prismaFeedbackRepo: FeedbackRepo = createPrismaFeedbackRepo(appDb);
