// Feedback service (design "Feedback creation transaction"; Req 6.9, 7.9, 7.10, 14.7, 14.8,
// 17.1 to 17.3, 17.7).
//
// The service reads and writes through a small `FeedbackRepo` interface. Route handlers pass the
// Prisma implementation at the bottom of this file; tests pass in-memory implementations. The
// caller has already passed the Permission_Guard, so `actor` is an authorized Member_Of_Project.
import {
  CreateFeedbackInput,
  PERMISSIONS,
  canEditMarkup,
  canOnItem,
  isContentEdit,
  makePatchFeedbackInput,
  PatchFeedbackFieldsSchema,
  refinePatchFeedback,
  isOriginAllowed,
  normalizePageUrl,
  originOf,
  parseAnchorValue,
  parseAreaValue,
  parseGroupValue,
} from "@pinpoint/shared";
import type {
  Anchor,
  AreaV1,
  Category,
  ContentEditInput,
  EnvironmentSnapshot,
  GroupV1,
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
import { Prisma } from "@/generated/prisma/client";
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
  InvalidAreaError,
  InvalidGroupError,
  InvalidPageUrlError,
  MarkupConflict,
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
 * Body schema for `POST /feedback`: `CreateFeedbackInput` with `anchor`, `area` and `group` left
 * unvalidated, so the service checks the page URL, its origin, the Anchor, the Area and the Group
 * in the design order and reports each as `invalid_anchor`, `invalid_area` or `invalid_group`
 * (Req 14.8; annotation-tools Req 6.4, 16.14). Unknown keys still fail; author keys are dropped.
 */
export const CreateFeedbackBody = CreateFeedbackInput.in
  .extend({ anchor: z.unknown(), area: z.unknown().optional(), group: z.unknown().optional() })
  .transform(({ authorId: _authorId, author: _author, ...rest }) => rest);
export type CreateFeedbackBody = z.output<typeof CreateFeedbackBody>;

/**
 * Body schema for `PATCH /feedback/:id`: `PatchFeedbackInput` (a triage patch or a Content_Edit)
 * with `area` and `group` left unvalidated, so `patchFeedback` reports them as `invalid_area` and
 * `invalid_group` like the create route (annotation-tools design, "API errors added"). The shared
 * refinements still report `area` or `group` without `anchor` and a missing
 * `expectedMarkupVersion` as `validation_failed` (Req 6.3, 20.5). Unknown keys still fail.
 */
export const PatchFeedbackBody = makePatchFeedbackInput(
  PatchFeedbackFieldsSchema.extend({
    area: z.unknown().optional(),
    group: z.unknown().optional(),
  }).superRefine(refinePatchFeedback),
);
export type PatchFeedbackBody = z.output<typeof PatchFeedbackBody>;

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
  /** AreaV1 of the Primary_Item, or null for element Feedback (annotation-tools Req 5, 6.5). */
  area: unknown;
  /** GroupV1 with Group_Items 2..n, or null (annotation-tools Req 16.13). */
  groupItems: unknown;
  /** Markup_Version; 1 for a new or migrated row (annotation-tools Req 20.1). */
  markupVersion: number;
  /** Time of the last Markup_Edit, or null (annotation-tools Req 17.10). */
  markupEditedAt: Date | null;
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
  /** Present only when the request had `area`, so an mvp request builds the mvp record (Req 6.2). */
  area?: AreaV1;
  /** The whole GroupV1, present only when the request had `group` (Req 16.13, 16.14). */
  groupItems?: GroupV1;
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
   * not null the write applies only while the stored Status still equals it; when
   * `expectedMarkupVersion` is given and not null, only while the stored Markup_Version still
   * equals it (annotation-tools Req 20.6). Both conditions are in the `WHERE` of the same
   * `UPDATE`. Returns null when no row matched: missing, deleted, in another Project, or changed
   * concurrently.
   */
  updateFeedback(
    projectId: string,
    feedbackId: string,
    expectedStatus: DbStatus | null,
    update: FeedbackUpdate,
    expectedMarkupVersion?: number | null,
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

/**
 * Fields a `PATCH feedback` writes. Status and resolved timestamp are always written together.
 *
 * `anchor` replaces the Primary_Item, so a write with `anchor` also writes `area`: the given
 * value, or null when `area` is absent (annotation-tools Req 10.5). A write with any of
 * `anchor`, `area` or `groupItems` increases `markupVersion` by one in the same statement
 * (Req 20.3). An absent `groupItems` keeps the stored Group_Items.
 */
export type FeedbackUpdate = {
  status?: { status: DbStatus; resolvedAt: Date | null };
  /** A Priority change leaves Content_Version, editedAt and Revisions alone (Req 6.4). */
  priority?: DbPriority;
  anchor?: Anchor;
  area?: AreaV1 | null;
  groupItems?: GroupV1 | null;
  markupEditedAt?: Date;
};

/** True when `update` writes Markup, so `markupVersion` increases (annotation-tools Req 20.3). */
export function writesMarkup(update: FeedbackUpdate): boolean {
  return (
    update.anchor !== undefined || update.area !== undefined || update.groupItems !== undefined
  );
}

/**
 * A stored Feedback with the number of its Visible_Replies. `deletedBy` is the deleting User of
 * a Deleted_Item, read only with `includeDeleted`.
 */
export type FeedbackDetailRow = FeedbackRow & {
  replyCount: number;
  deletedBy?: { name: string } | null;
};

/**
 * Who a DTO is built for: the principal's User ID and current Role in the Project. It decides
 * `canEditMarkup` (annotation-tools Req 17.1, 17.9).
 */
export type FeedbackViewer = { userId: string; role: Role };

/** The authorized caller: the principal's User ID, Role and the path Project. */
export type FeedbackActor = FeedbackViewer & { projectId: string };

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
  area?: unknown;
  group?: unknown;
};

// ---------------------------------------------------------------------------------------------
// Service functions

/**
 * The DTO of `row` for `viewer`. Every mvp field is unchanged (annotation-tools Req 6.7); the
 * Markup fields are always present, null when unset (Req 6.5, 20.2), and `canEditMarkup` uses
 * the shared rule the `PATCH` check uses, so the two cannot disagree (Req 17.9). A null
 * `viewer` builds a read-only DTO, as for a Deleted_Item, which nobody can edit (Req 13.6).
 */
export function toFeedbackDTO(row: FeedbackRow, viewer: FeedbackViewer | null): FeedbackDTO {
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
    area: row.area ?? null,
    group: row.groupItems ?? null,
    markupVersion: row.markupVersion,
    markupEditedAt: row.markupEditedAt === null ? null : row.markupEditedAt.toISOString(),
    canEditMarkup: viewer !== null && canEditMarkup(viewer.role, row.authorId === viewer.userId),
  };
}

/** True for a Prisma unique-constraint violation (`P2002`). */
export function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === "P2002";
}

/**
 * Creates Feedback with Status Open for the principal (Req 6.9, 17.1). Checks run in this order
 * and each failure writes nothing: invalid page URL (Req 7.10), page origin not allowed
 * (Req 7.9), invalid Anchor (Req 14.7, 14.8), invalid Area, invalid Group (annotation-tools
 * Req 6.1, 6.4, 16.14). The Page upsert, the Pin number, the Feedback with its Priority,
 * Environment_Snapshot (Req 2.3, 5.6) and Markup, and its Revision 1 (Req 12.1) share one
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

  let area: AreaV1 | undefined;
  if (input.area !== undefined) {
    const parsed = parseAreaValue(input.area);
    if (!parsed.ok) throw new InvalidAreaError();
    area = parsed.value;
  }
  let group: GroupV1 | undefined;
  if (input.group !== undefined) {
    const parsed = parseGroupValue(input.group);
    if (!parsed.ok) throw new InvalidGroupError();
    group = parsed.value;
  }

  // Built field by field, so no request key other than these reaches the repository. `area` and
  // `groupItems` are added only when given, so a request without them builds the mvp record.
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
    ...(area !== undefined ? { area } : {}),
    ...(group !== undefined ? { groupItems: group } : {}),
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
  return toFeedbackDTO(row, actor);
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
  viewer: FeedbackViewer,
): Promise<FeedbackDTO[]> {
  const canonical = normalizePageUrl(pageUrl);
  if (!canonical.ok) throw new ValidationFailed(["pageUrl"]);
  const rows = await repo.listPageFeedback(projectId, canonical.value, MAX_PAGE_FEEDBACK);
  return rows.map((row) => toFeedbackDTO(row, viewer));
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
  viewer: FeedbackViewer,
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
  const items = pageRows.map((row) => toFeedbackDTO(row, viewer));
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
  viewer: FeedbackViewer,
  options: FindFeedbackOptions = {},
): Promise<FeedbackDTO> {
  const row = await repo.findFeedback(
    projectId,
    feedbackId,
    options.includeDeleted === true ? { includeDeleted: true } : undefined,
  );
  if (row === null) throw new NotFound();
  const dto: FeedbackDTO = { ...toFeedbackDTO(row, viewer), replyCount: row.replyCount };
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
  area?: unknown;
  group?: unknown;
  expectedVersion?: number | undefined;
};

/**
 * The Role-only operation the route guard checks for a `PATCH feedback` body: a Status change
 * when `status` is present, even with an Anchor or Priority (Req 20.5); a reattach when only an
 * Anchor, optionally with a Priority, is present (Req 28.5). A Content_Edit or a Priority-only
 * body needs only Membership here (`feedback.view`); `patchFeedback` then applies the
 * author-aware item rules `feedback.edit` and `feedback.priority` (Req 6.1, 6.2, 9.9).
 *
 * `area` and `group` are only accepted with `anchor`, so such a body without `status` is a
 * reattach and its route minimum is Reviewer; `patchFeedback` applies `canEditMarkup` after
 * loading the Feedback, which keeps 404 before 403 (annotation-tools Req 10.2, 17.9).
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

/**
 * The caller of `patchFeedback`: User ID, current Role and whether the Project is archived. The
 * User ID and Role also decide `canEditMarkup` in the returned DTO (annotation-tools Req 17.9).
 */
export type PatchActor = FeedbackViewer & { archived: boolean };

/**
 * A triage patch as `PatchFeedbackBody` outputs it. `area` and `group` may still be unvalidated:
 * `patchFeedback` checks them with their parsers.
 */
export type TriagePatchRequest = Omit<TriagePatchInput, "area" | "group"> & {
  /** `null` turns the Feedback into element Feedback (annotation-tools Req 10.3). */
  area?: unknown;
  /** `null` removes the Group_Items after the Primary_Item; absent keeps them. */
  group?: unknown;
};

/** A validated `PATCH feedback` body: a triage patch or a Content_Edit. */
export type PatchFeedbackRequest = TriagePatchRequest | ContentEditInput;

/** `null` stays null; any other value must pass `parse`, or `fail` is thrown. */
function parseNullable<T>(
  value: unknown,
  parse: (value: unknown) => { ok: true; value: T } | { ok: false },
  fail: () => Error,
): T | null {
  if (value === null) return null;
  const parsed = parse(value);
  if (!parsed.ok) throw fail();
  return parsed.value;
}

/** The Markup of a triage patch after its parsers ran; `undefined` when the key was absent. */
type ParsedMarkup = { area: AreaV1 | null | undefined; group: GroupV1 | null | undefined };

/**
 * Applies a validated `PATCH feedback` body (design "services/feedback.ts"; annotation-tools
 * design "`PATCH` feedback").
 *
 * The route guard has already checked Membership and, for `status` and `anchor`, the Role
 * (`operationForPatch`). The Anchor and the cross-field rules were already checked by the body
 * schema (Req 28.8; annotation-tools Req 6.3, 20.5). Steps, in the guard order
 * Not_Found_Response, 403, 409:
 *
 * 0. Check a non-null `area` with the Area_Parser and a non-null `group` with the Group_Parser,
 *    failing with `invalid_area` or `invalid_group` and writing nothing (annotation-tools Req 6.4,
 *    16.13, 17.10).
 * 1. Load the Feedback, or 404.
 * 2. The item rules that depend on authorship run against the stored Feedback:
 *    - a Content_Edit needs `feedback.edit`, so only the Item_Author, never another Owner
 *      (Req 9.9);
 *    - a `priority` needs `feedback.priority`: Owner, Member or the Item_Author (Req 6.1, 6.2);
 *    - a non-null `area` or any `group` key needs `canEditMarkup` (annotation-tools Req 10.1,
 *      16.12, 17.9). `anchor` with `area: null` stays open to every Role;
 *    - a Content_Edit or Priority write on an archived Project is 409 `project_archived`
 *      (Req 13.11).
 * 3. Write the Content_Edit (`saveContentEdit`) or the triage patch (`saveTriagePatch`).
 *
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
  const triage = isContentEdit(input) ? null : input;
  const markup: ParsedMarkup = {
    area:
      triage?.area !== undefined
        ? parseNullable(triage.area, parseAreaValue, () => new InvalidAreaError())
        : undefined,
    group:
      triage?.group !== undefined
        ? parseNullable(triage.group, parseGroupValue, () => new InvalidGroupError())
        : undefined,
  };

  const current = await repo.findFeedback(projectId, feedbackId);
  if (current === null) throw new NotFound();
  const { replyCount: _replyCount, ...row } = current;
  const isAuthor = row.authorId === actor.userId;

  if (triage === null) {
    if (!canOnItem(actor.role, "feedback.edit", isAuthor)) throw new Forbidden();
    if (actor.archived) throw new ProjectArchived();
    return saveContentEdit(repo, projectId, row, input as ContentEditInput, now, actor);
  }

  if (
    ((markup.area !== undefined && markup.area !== null) || markup.group !== undefined) &&
    !canEditMarkup(actor.role, isAuthor)
  ) {
    throw new Forbidden();
  }
  if (triage.priority !== undefined) {
    if (!canOnItem(actor.role, "feedback.priority", isAuthor)) throw new Forbidden();
    if (actor.archived) throw new ProjectArchived();
  }
  return saveTriagePatch(repo, projectId, row, triage, markup, now, actor);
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
  viewer: FeedbackViewer,
): Promise<FeedbackDTO> {
  const result = applyContentEdit(row, edit, now);
  if (result.kind === "noop") return toFeedbackDTO(row, viewer);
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
    if (updated !== null) return toFeedbackDTO(updated, viewer);
  }
  // Stale `expectedVersion`, or another edit won the conditional write.
  const latest = await repo.findFeedback(projectId, row.id);
  if (latest === null) throw new NotFound();
  const { replyCount: _replyCount, ...latestRow } = latest;
  throw new VersionConflict(toFeedbackDTO(latestRow, viewer));
}

/**
 * Writes the Status, Priority, Anchor and Markup of a triage patch as one update. Content,
 * Content_Version and editedAt are never written here (Req 6.4).
 *
 * - Status as in mvp; a Status change is written with the expected current Status in the
 *   `where`, so a concurrent change gives 409 and writes nothing.
 * - `anchor` with `area` (null when absent, annotation-tools Req 10.5); `groupItems` when the
 *   `group` key is present; `markupEditedAt` when an `area` or `group` key is present
 *   (Req 17.10). The repository increases `markupVersion` for any Markup write (Req 20.3).
 * - The expected Markup_Version, when given, is in the `WHERE` of the same statement (Req 20.6).
 *   When no row matched, the Feedback is re-read and `MarkupConflict` thrown with it (409,
 *   Req 20.7); otherwise the mvp mapping applies.
 *
 * A request that changes nothing returns the Feedback as stored (Req 20.8).
 */
async function saveTriagePatch(
  repo: FeedbackRepo,
  projectId: string,
  row: FeedbackRow,
  input: TriagePatchRequest,
  markup: ParsedMarkup,
  now: Date,
  viewer: FeedbackViewer,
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
  // `area` without `anchor` is rejected by `PatchFeedbackInput`; an anchor-only body leaves
  // `area` absent, and the repository writes null with the Anchor (annotation-tools Req 10.5).
  if (markup.area !== undefined) update.area = markup.area;
  if (markup.group !== undefined) update.groupItems = markup.group;
  if (markup.area !== undefined || markup.group !== undefined) update.markupEditedAt = now;
  if (update.status === undefined && update.priority === undefined && !writesMarkup(update)) {
    return toFeedbackDTO(row, viewer);
  }

  const expectedStatus = update.status !== undefined ? row.status : null;
  const expectedMarkupVersion = input.expectedMarkupVersion ?? null;
  const updated = await repo.updateFeedback(
    projectId,
    feedbackId,
    expectedStatus,
    update,
    expectedMarkupVersion,
  );
  if (updated !== null) return toFeedbackDTO(updated, viewer);

  if (expectedMarkupVersion !== null) {
    const latest = await repo.findFeedback(projectId, feedbackId);
    if (latest === null) throw new NotFound();
    const { replyCount: _count, ...latestRow } = latest;
    // The version still matches, so the Status condition failed: the mvp Status conflict.
    if (latestRow.markupVersion === expectedMarkupVersion && expectedStatus !== null) {
      throw new StatusConflict();
    }
    throw new MarkupConflict(toFeedbackDTO(latestRow, viewer));
  }
  throw expectedStatus !== null ? new StatusConflict() : new NotFound();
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
} as const satisfies Prisma.FeedbackSelect;

/** A JSON column value: the object, or SQL NULL for `null` (Prisma rejects a plain `null`). */
function jsonOrDbNull(
  value: AreaV1 | GroupV1 | null,
): Prisma.InputJsonObject | typeof Prisma.DbNull {
  return value === null ? Prisma.DbNull : (value as unknown as Prisma.InputJsonObject);
}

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
    createFeedback: ({ environment, area, groupItems, ...record }) =>
      tx.feedback.create({
        data: {
          ...record,
          anchor: record.anchor as Prisma.InputJsonObject,
          // An absent `environment` leaves the column NULL (Req 2.5); absent Markup keys leave
          // the columns at their null default.
          ...(environment !== null
            ? { environment: environment as unknown as Prisma.InputJsonObject }
            : {}),
          ...(area !== undefined ? { area: area as unknown as Prisma.InputJsonObject } : {}),
          ...(groupItems !== undefined
            ? { groupItems: groupItems as unknown as Prisma.InputJsonObject }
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
    async updateFeedback(projectId, feedbackId, expectedStatus, update, expectedMarkupVersion) {
      const prisma = await db();
      const where: Prisma.FeedbackWhereInput = {
        id: feedbackId,
        page: { projectId },
        deletedAt: null,
      };
      if (expectedStatus !== null) where.status = expectedStatus;
      // In the `WHERE` of the same `UPDATE`, so two writers with the same version cannot both
      // succeed (annotation-tools Req 20.6; checked by the task 3.2 database test).
      if (expectedMarkupVersion !== undefined && expectedMarkupVersion !== null) {
        where.markupVersion = expectedMarkupVersion;
      }
      const data: Prisma.FeedbackUpdateManyMutationInput = {};
      if (update.status !== undefined) {
        data.status = update.status.status;
        data.resolvedAt = update.status.resolvedAt;
      }
      if (update.priority !== undefined) data.priority = update.priority;
      if (update.anchor !== undefined) data.anchor = update.anchor as Prisma.InputJsonObject;
      // Writing the Anchor replaces the Primary_Item, so its Area goes with it (Req 10.5).
      if (update.anchor !== undefined || update.area !== undefined) {
        data.area = jsonOrDbNull(update.area ?? null);
      }
      if (update.groupItems !== undefined) data.groupItems = jsonOrDbNull(update.groupItems);
      if (update.markupEditedAt !== undefined) data.markupEditedAt = update.markupEditedAt;
      if (writesMarkup(update)) data.markupVersion = { increment: 1 };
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
