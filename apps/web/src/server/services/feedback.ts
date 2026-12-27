// Feedback service (design "Feedback creation transaction"; Req 6.9, 7.9, 7.10, 14.7, 14.8,
// 17.1 to 17.3, 17.7).
//
// The service reads and writes through a small `FeedbackRepo` interface. Route handlers pass the
// Prisma implementation at the bottom of this file; tests pass in-memory implementations. The
// caller has already passed the Permission_Guard, so `actor` is an authorized Member_Of_Project.
import {
  CreateFeedbackInput,
  PERMISSIONS,
  PatchFeedbackFieldsSchema,
  refinePatchFeedback,
  canEditMarkup,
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
  GroupV1,
  FeedbackDTO,
  ListResponse,
  Operation,
  Role,
  Status,
} from "@pinpoint/shared";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { decodeCursor, encodeCursor } from "../cursor";
import type { CursorOptions, CursorPosition } from "../cursor";
import { appDb } from "../db-source";
import type { DbSource } from "../db-source";
import { fromDbCategory, fromDbStatus, toDbCategory, toDbStatus } from "../enum-map";
import type { DbCategory, DbStatus } from "../enum-map";
import {
  InvalidAnchorError,
  InvalidAreaError,
  InvalidGroupError,
  Forbidden,
  InvalidPageUrlError,
  MarkupConflict,
  NotFound,
  PageOriginNotAllowed,
  StatusConflict,
  ValidationFailed,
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
 * Body schema for `PATCH /feedback/:id`: `PatchFeedbackInput` with `area` and `group` left
 * unvalidated, so `patchFeedback` reports them as `invalid_area` and `invalid_group` like the
 * create route (annotation-tools design, "API errors added"). The shared refinements still report
 * `area` or `group` without `anchor` and a missing `expectedMarkupVersion` as `validation_failed`
 * (Req 6.3, 20.5). Unknown keys still fail.
 */
export const PatchFeedbackBody = PatchFeedbackFieldsSchema.extend({
  area: z.unknown().optional(),
  group: z.unknown().optional(),
}).superRefine(refinePatchFeedback);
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
  anchor: unknown;
  createdAt: Date;
  resolvedAt: Date | null;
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
  anchor: Anchor;
  /** Present only when the request had `area`, so an mvp request builds the mvp record (Req 6.2). */
  area?: AreaV1;
  /** The whole GroupV1, present only when the request had `group` (Req 16.13, 16.14). */
  groupItems?: GroupV1;
};

/** Writes available inside one database transaction. */
export interface FeedbackWriter {
  /** Finds or creates the Page for `(projectId, canonicalUrl)`. */
  upsertPage(projectId: string, canonicalUrl: string): Promise<{ id: string }>;
  createFeedback(record: NewFeedbackRecord): Promise<FeedbackRow>;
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
   * not null the write applies only while the stored Status still equals it; when
   * `expectedMarkupVersion` is given and not null, only while the stored Markup_Version still
   * equals it (annotation-tools Req 20.6). Both conditions are in the `WHERE` of the same
   * `UPDATE`. Returns null when no row matched: missing, in another Project, or changed
   * concurrently.
   */
  updateFeedback(
    projectId: string,
    feedbackId: string,
    expectedStatus: DbStatus | null,
    update: FeedbackUpdate,
    expectedMarkupVersion?: number | null,
  ): Promise<FeedbackRow | null>;
}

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

/** A stored Feedback with the number of its Replies. */
export type FeedbackDetailRow = FeedbackRow & { replyCount: number };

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
  anchor?: unknown;
  area?: unknown;
  group?: unknown;
};

// ---------------------------------------------------------------------------------------------
// Service functions

/**
 * The DTO of `row` for `viewer`. Every mvp field is unchanged (annotation-tools Req 6.7); the
 * Markup fields are always present, null when unset (Req 6.5, 20.2), and `canEditMarkup` uses
 * the shared rule the `PATCH` check uses, so the two cannot disagree (Req 17.9).
 */
export function toFeedbackDTO(row: FeedbackRow, viewer: FeedbackViewer): FeedbackDTO {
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
    anchor: row.anchor,
    createdAt: row.createdAt.toISOString(),
    resolvedAt: row.resolvedAt === null ? null : row.resolvedAt.toISOString(),
    area: row.area ?? null,
    group: row.groupItems ?? null,
    markupVersion: row.markupVersion,
    markupEditedAt: row.markupEditedAt === null ? null : row.markupEditedAt.toISOString(),
    canEditMarkup: canEditMarkup(viewer.role, row.authorId === viewer.userId),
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
 * Req 6.1, 6.4, 16.14). The Page upsert and the Feedback insert share one transaction. The Prisma
 * `upsertPage` never raises P2002 for a concurrent first write of the same Page; the one retry on
 * P2002 remains for repositories that do.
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
  const record = (pageId: string): NewFeedbackRecord => ({
    pageId,
    authorId: actor.userId,
    title: input.title,
    body: input.body,
    category: toDbCategory(input.category),
    status: "OPEN",
    resolvedAt: null,
    anchor: anchor.value,
    ...(area !== undefined ? { area } : {}),
    ...(group !== undefined ? { groupItems: group } : {}),
  });
  const run = () =>
    repo.transaction(async (tx) => {
      const page = await tx.upsertPage(actor.projectId, canonical.value);
      return tx.createFeedback(record(page.id));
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

/** The Feedback with author name and Reply count, or the Not_Found_Response (Req 17.5). */
export async function getFeedbackDetail(
  repo: FeedbackRepo,
  projectId: string,
  feedbackId: string,
  viewer: FeedbackViewer,
): Promise<FeedbackDTO> {
  const row = await repo.findFeedback(projectId, feedbackId);
  if (row === null) throw new NotFound();
  return { ...toFeedbackDTO(row, viewer), replyCount: row.replyCount };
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
  anchor?: unknown;
  area?: unknown;
  group?: unknown;
};

/**
 * The operation of a `PATCH feedback` body: a Status change when `status` is present, even with
 * an Anchor; otherwise a reattach (Req 20.5, 28.5). A body with `area` or `group` and no `status`
 * is a reattach too, so its route minimum is Reviewer; `patchFeedback` applies `canEditMarkup`
 * after loading the Feedback, which keeps 404 before 403 (annotation-tools Req 10.2, 17.9).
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
 * A `PATCH feedback` body as `PatchFeedbackBody` (or `PatchFeedbackInput`) outputs it. `area` and
 * `group` may still be unvalidated: `patchFeedback` checks them with their parsers.
 */
export type PatchFeedbackRequest = PatchFeedbackFields & {
  anchor?: Anchor | undefined;
  /** `null` turns the Feedback into element Feedback (annotation-tools Req 10.3). */
  area?: unknown;
  /** `null` removes the Group_Items after the Primary_Item; absent keeps them. */
  group?: unknown;
  expectedMarkupVersion?: number | undefined;
};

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

/**
 * Applies a `PATCH feedback` body (design "`PATCH` feedback"). The Anchor and the cross-field
 * rules were already checked by the body schema (Req 28.8; annotation-tools Req 6.3, 20.5).
 * Steps:
 *
 * 0. Check a non-null `area` with the Area_Parser and a non-null `group` with the Group_Parser,
 *    failing with `invalid_area` or `invalid_group` and writing nothing (annotation-tools Req 6.4,
 *    16.13, 17.10).
 * 1. Load the Feedback, or 404.
 * 2. A non-null `area` or any `group` key needs `canEditMarkup`, or 403 with nothing changed
 *    (annotation-tools Req 10.1, 16.12, 17.9). `anchor` with `area: null` stays open to every Role.
 * 3. Build one update: Status as in mvp; `anchor` with `area` (null when absent, Req 10.5);
 *    `groupItems` when the `group` key is present; `markupEditedAt` when an `area` or `group` key
 *    is present (Req 17.10). The repository increases `markupVersion` for any Markup write
 *    (Req 20.3).
 * 4. Write with the expected Status (for a Status change) and the expected Markup_Version (when
 *    given) in the `WHERE` of the same statement (Req 20.6).
 * 5. When no row matched and the body had `expectedMarkupVersion`, re-read the Feedback and throw
 *    `MarkupConflict` with it (409, Req 20.7); otherwise keep the mvp mapping.
 *
 * A request that changes nothing returns the Feedback as stored (Req 20.8).
 */
export async function patchFeedback(
  repo: FeedbackRepo,
  projectId: string,
  feedbackId: string,
  input: PatchFeedbackRequest,
  now: Date,
  viewer: FeedbackViewer,
): Promise<FeedbackDTO> {
  const hasArea = input.area !== undefined;
  const hasGroup = input.group !== undefined;
  const area = hasArea
    ? parseNullable(input.area, parseAreaValue, () => new InvalidAreaError())
    : undefined;
  const group = hasGroup
    ? parseNullable(input.group, parseGroupValue, () => new InvalidGroupError())
    : undefined;

  const current = await repo.findFeedback(projectId, feedbackId);
  if (current === null) throw new NotFound();
  const { replyCount: _replyCount, ...row } = current;

  if (
    ((hasArea && area !== null) || hasGroup) &&
    !canEditMarkup(viewer.role, row.authorId === viewer.userId)
  ) {
    throw new Forbidden();
  }

  const update: FeedbackUpdate = {};
  if (input.status !== undefined) {
    const before: StatusState = { status: fromDbStatus(row.status), resolvedAt: row.resolvedAt };
    const after = applyStatusChange(before, input.status, now);
    if (after.status !== before.status) {
      update.status = { status: toDbStatus(after.status), resolvedAt: after.resolvedAt };
    }
  }
  if (input.anchor !== undefined) update.anchor = applyReattach(row, input.anchor).anchor;
  // `area` without `anchor` is rejected by `PatchFeedbackInput`; an anchor-only body leaves
  // `area` absent, and the repository writes null with the Anchor (annotation-tools Req 10.5).
  if (area !== undefined) update.area = area;
  if (group !== undefined) update.groupItems = group;
  if (hasArea || hasGroup) update.markupEditedAt = now;
  if (update.status === undefined && !writesMarkup(update)) {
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
  anchor: true,
  createdAt: true,
  resolvedAt: true,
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
    createFeedback: ({ area, groupItems, ...record }) =>
      tx.feedback.create({
        data: {
          ...record,
          anchor: record.anchor as Prisma.InputJsonObject,
          // Absent keys leave the columns at their null default.
          ...(area !== undefined ? { area: area as unknown as Prisma.InputJsonObject } : {}),
          ...(groupItems !== undefined
            ? { groupItems: groupItems as unknown as Prisma.InputJsonObject }
            : {}),
        },
        select: feedbackSelect,
      }),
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
    async updateFeedback(projectId, feedbackId, expectedStatus, update, expectedMarkupVersion) {
      const prisma = await db();
      const where: Prisma.FeedbackWhereInput = { id: feedbackId, page: { projectId } };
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
