// Revision_History service (design "services/revisions.ts"; Req 12.3, 12.4, 12.12).
//
// The service reads through a small `RevisionRepo` interface. Route handlers pass the Prisma
// implementation at the bottom of this file; tests pass in-memory implementations. The caller
// has already passed the Permission_Guard and checked that the Feedback or Reply belongs to the
// path Project, so this file does no access checks. Revisions are append-only (Req 12.10): this
// file only reads them.
import type { RevisionDTO } from "@pinpoint/shared";
import type { Prisma } from "@/generated/prisma/client";
import { appDb } from "../db-source";
import type { DbSource } from "../db-source";
import { fromDbCategory } from "../enum-map";
import type { DbCategory } from "../enum-map";

// ---------------------------------------------------------------------------------------------
// Repository interface

/** A stored Revision with the fields its DTO needs. */
export type RevisionRow = {
  version: number;
  title: string | null;
  body: string;
  category: DbCategory | null;
  savedAt: Date;
  editor: { name: string };
};

export interface RevisionRepo {
  /** Every Revision of the Feedback. The Prisma implementation orders `version` ascending. */
  listFeedbackRevisions(feedbackId: string): Promise<RevisionRow[]>;
  /** Every Revision of the Reply. The Prisma implementation orders `version` ascending. */
  listReplyRevisions(replyId: string): Promise<RevisionRow[]>;
}

// ---------------------------------------------------------------------------------------------
// Service functions

/**
 * Maps a stored Revision to its DTO. `title` and `category` are set only when stored, which is
 * the case for Feedback Revisions and never for Reply Revisions (Req 12.3, 12.4).
 */
export function toRevisionDTO(row: RevisionRow): RevisionDTO {
  const dto: RevisionDTO = {
    version: row.version,
    body: row.body,
    editorName: row.editor.name,
    savedAt: row.savedAt.toISOString(),
  };
  if (row.title !== null) dto.title = row.title;
  if (row.category !== null) dto.category = fromDbCategory(row.category);
  return dto;
}

/** Returns a new array ordered by `version` ascending; the input is not changed. */
function byVersion(rows: readonly RevisionRow[]): RevisionRow[] {
  return [...rows].sort((a, b) => a.version - b.version);
}

/** The Revision_History of a Feedback, oldest first (Req 12.3, 12.12). */
export async function listFeedbackRevisions(
  repo: RevisionRepo,
  feedbackId: string,
): Promise<RevisionDTO[]> {
  const rows = await repo.listFeedbackRevisions(feedbackId);
  return byVersion(rows).map(toRevisionDTO);
}

/** The Revision_History of a Reply, oldest first (Req 12.4, 12.12). */
export async function listReplyRevisions(
  repo: RevisionRepo,
  replyId: string,
): Promise<RevisionDTO[]> {
  const rows = await repo.listReplyRevisions(replyId);
  return byVersion(rows).map(toRevisionDTO);
}

// ---------------------------------------------------------------------------------------------
// Prisma implementation

const revisionSelect = {
  version: true,
  title: true,
  body: true,
  category: true,
  savedAt: true,
  editor: { select: { name: true } },
} as const satisfies Prisma.RevisionSelect;

/** The Prisma repository on the client from `db`; database tests pass a test client. */
export function createPrismaRevisionRepo(db: DbSource): RevisionRepo {
  return {
    async listFeedbackRevisions(feedbackId) {
      const prisma = await db();
      return prisma.revision.findMany({
        where: { feedbackId },
        orderBy: { version: "asc" },
        select: revisionSelect,
      });
    },
    async listReplyRevisions(replyId) {
      const prisma = await db();
      return prisma.revision.findMany({
        where: { replyId },
        orderBy: { version: "asc" },
        select: revisionSelect,
      });
    },
  };
}

export const prismaRevisionRepo: RevisionRepo = createPrismaRevisionRepo(appDb);
