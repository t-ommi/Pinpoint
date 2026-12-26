// Feedback service (design "Feedback creation transaction"; Req 6.9, 7.9, 7.10, 14.7, 14.8,
// 17.1 to 17.3, 17.7).
//
// The service reads and writes through a small `FeedbackRepo` interface. Route handlers pass the
// Prisma implementation at the bottom of this file; tests pass in-memory implementations. The
// caller has already passed the Permission_Guard, so `actor` is an authorized Member_Of_Project.
import {
  CreateFeedbackInput,
  isOriginAllowed,
  normalizePageUrl,
  originOf,
  parseAnchorValue,
} from "@pinpoint/shared";
import type { Anchor, Category, FeedbackDTO } from "@pinpoint/shared";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { appDb } from "../db-source";
import type { DbSource } from "../db-source";
import { fromDbCategory, fromDbStatus, toDbCategory } from "../enum-map";
import type { DbCategory, DbStatus } from "../enum-map";
import {
  InvalidAnchorError,
  InvalidPageUrlError,
  NotFound,
  PageOriginNotAllowed,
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
  anchor: unknown;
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
  anchor: Anchor;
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
}

/** The authorized caller: the principal's User ID and the path Project. */
export type FeedbackActor = { userId: string; projectId: string };

/** What the service reads from a create request. Any other key, such as `authorId`, is unused. */
export type CreateFeedbackRequest = {
  pageUrl: string;
  title: string;
  body: string;
  category: Category;
  anchor?: unknown;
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
    anchor: row.anchor,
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
 * (Req 7.9), invalid Anchor (Req 14.7, 14.8). The Page upsert and the Feedback insert share one
 * transaction; when two requests create the same Page at once, the transaction is retried once.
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
  const record = (pageId: string): NewFeedbackRecord => ({
    pageId,
    authorId: actor.userId,
    title: input.title,
    body: input.body,
    category: toDbCategory(input.category),
    status: "OPEN",
    resolvedAt: null,
    anchor: anchor.value,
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
  page: { select: { projectId: true, canonicalUrl: true } },
  author: { select: { name: true } },
} as const satisfies Prisma.FeedbackSelect;

function prismaWriter(tx: Prisma.TransactionClient): FeedbackWriter {
  return {
    upsertPage: (projectId, canonicalUrl) =>
      tx.page.upsert({
        where: { projectId_canonicalUrl: { projectId, canonicalUrl } },
        create: { projectId, canonicalUrl },
        update: {},
        select: { id: true },
      }),
    createFeedback: (record) =>
      tx.feedback.create({
        data: { ...record, anchor: record.anchor as Prisma.InputJsonObject },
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
  };
}

export const prismaFeedbackRepo: FeedbackRepo = createPrismaFeedbackRepo(appDb);
