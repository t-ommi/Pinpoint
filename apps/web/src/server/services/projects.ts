// Project service (design "Route handlers"; Req 5.1 to 5.8, 5.10).
//
// The service reads and writes through a small `ProjectRepo` interface. Route handlers pass the
// Prisma implementation at the bottom of this file; tests pass in-memory implementations, and
// database tests can wrap the Prisma implementation to inject a failure inside the creation
// transaction. Callers of `updateProject` and `archiveProject` have already passed the
// Permission_Guard as Owner of the Project.
import { originOf } from "@pinpoint/shared";
import type { CreateProjectInput, Role, UpdateProjectInput } from "@pinpoint/shared";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { appDb } from "../db-source";
import type { DbSource } from "../db-source";
import { fromDbRole } from "../enum-map";
import type { DbRole } from "../enum-map";
import { NotFound, ProjectNotCreated } from "../errors";

/**
 * Query of `GET /api/projects`. Without `archived`, or with `archived=false`, only active
 * Projects are listed; `archived=true` lists only archived Projects (Req 5.8).
 */
export const ProjectListQuery = z.strictObject({
  archived: z.enum(["true", "false"]).optional(),
});
export type ProjectListQuery = z.infer<typeof ProjectListQuery>;

export type ProjectDTO = {
  id: string;
  name: string;
  baseUrl: string;
  allowedOrigins: string[];
  archivedAt: string | null;
  createdAt: string;
  /** The caller's Role in the Project. */
  role: Role;
};

// ---------------------------------------------------------------------------------------------
// Repository interface

/** A stored Project with the fields its DTO needs. */
export type ProjectRow = {
  id: string;
  name: string;
  baseUrl: string;
  allowedOrigins: string[];
  archivedAt: Date | null;
  createdAt: Date;
};

/** A Project the User is a member of, with the User's Role. */
export type MemberProjectRow = ProjectRow & { role: DbRole };

export type NewProjectRecord = {
  ownerId: string;
  name: string;
  baseUrl: string;
  allowedOrigins: string[];
};

/** Writes available inside the Project creation transaction. */
export interface ProjectWriter {
  createProject(record: NewProjectRecord): Promise<ProjectRow>;
  createOwnerMembership(projectId: string, userId: string): Promise<void>;
}

export type ProjectSettings = { name: string; baseUrl: string; allowedOrigins: string[] };

export interface ProjectRepo {
  /** Projects where `userId` has a Membership, filtered by archived state. */
  listForUser(userId: string, archived: boolean): Promise<MemberProjectRow[]>;
  /** Runs `fn` in one transaction; a thrown error rolls every write back. */
  transaction<T>(fn: (tx: ProjectWriter) => Promise<T>): Promise<T>;
  /** Saves name, Base_URL and Allowed_Origins in one write; null when there is no such Project. */
  updateSettings(projectId: string, settings: ProjectSettings): Promise<ProjectRow | null>;
  /**
   * Sets `archivedAt` to `at` unless already set, and changes nothing else. Returns the Project,
   * or null when there is no such Project.
   */
  archive(projectId: string, at: Date): Promise<ProjectRow | null>;
}

// ---------------------------------------------------------------------------------------------
// Service functions

export function toProjectDTO(row: ProjectRow, role: Role): ProjectDTO {
  return {
    id: row.id,
    name: row.name,
    baseUrl: row.baseUrl,
    allowedOrigins: [...row.allowedOrigins],
    archivedAt: row.archivedAt === null ? null : row.archivedAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    role,
  };
}

/** Case-insensitive name order, ties broken by ID so the order is stable. */
function compareProjects(a: ProjectRow, b: ProjectRow): number {
  const an = a.name.toLowerCase();
  const bn = b.name.toLowerCase();
  if (an !== bn) return an < bn ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** The User's Projects, active ones by default or archived ones with `archived` (Req 5.8). */
export async function listProjects(
  repo: ProjectRepo,
  userId: string,
  archived = false,
): Promise<ProjectDTO[]> {
  const rows = await repo.listForUser(userId, archived);
  return rows
    .filter((row) => (row.archivedAt !== null) === archived)
    .sort(compareProjects)
    .map((row) => toProjectDTO(row, fromDbRole(row.role)));
}

/**
 * Creates the Project and the creator's Owner Membership in one transaction (Req 5.1). The
 * Allowed_Origins start as exactly the Base_URL origin, normalized (Req 5.2). When the
 * transaction fails nothing is saved and `ProjectNotCreated` is thrown; `onFailure` receives
 * the original error for the server log (Req 5.10).
 */
export async function createProject(
  repo: ProjectRepo,
  userId: string,
  input: CreateProjectInput,
  onFailure: (err: unknown) => void = () => undefined,
): Promise<ProjectDTO> {
  const origin = originOf(input.baseUrl);
  // `CreateProjectInput` accepts only absolute http(s) URLs, so this is a programming error.
  if (origin === null) throw new Error("createProject: baseUrl has no origin");
  const record: NewProjectRecord = {
    ownerId: userId,
    name: input.name,
    baseUrl: input.baseUrl,
    allowedOrigins: [origin],
  };
  let row: ProjectRow;
  try {
    row = await repo.transaction(async (tx) => {
      const project = await tx.createProject(record);
      await tx.createOwnerMembership(project.id, userId);
      return project;
    });
  } catch (err) {
    onFailure(err);
    throw new ProjectNotCreated();
  }
  return toProjectDTO(row, "Owner");
}

/**
 * Saves the Project settings (Req 5.4). `UpdateProjectInput` has already trimmed the name,
 * checked the Base_URL and normalized and deduplicated 1 to 20 origins, so an invalid
 * submission never reaches this function (Req 5.5).
 */
export async function updateProject(
  repo: ProjectRepo,
  projectId: string,
  role: Role,
  input: UpdateProjectInput,
): Promise<ProjectDTO> {
  const row = await repo.updateSettings(projectId, {
    name: input.name,
    baseUrl: input.baseUrl,
    allowedOrigins: [...new Set(input.allowedOrigins)],
  });
  if (row === null) throw new NotFound();
  return toProjectDTO(row, role);
}

/**
 * Archives the Project at `now` (Req 5.6). Pages, Feedback, Replies, Memberships and Invites are
 * not touched. Archiving an archived Project keeps its first timestamp.
 */
export async function archiveProject(
  repo: ProjectRepo,
  projectId: string,
  role: Role,
  now: Date,
): Promise<ProjectDTO> {
  const row = await repo.archive(projectId, now);
  if (row === null) throw new NotFound();
  return toProjectDTO(row, role);
}

// ---------------------------------------------------------------------------------------------
// Prisma implementation

const projectSelect = {
  id: true,
  name: true,
  baseUrl: true,
  allowedOrigins: true,
  archivedAt: true,
  createdAt: true,
} as const satisfies Prisma.ProjectSelect;

/** The writer used inside `prisma.$transaction`; exported for database tests. */
export function prismaProjectWriter(tx: Prisma.TransactionClient): ProjectWriter {
  return {
    createProject: (record) => tx.project.create({ data: record, select: projectSelect }),
    async createOwnerMembership(projectId, userId) {
      await tx.membership.create({
        data: { projectId, userId, role: "OWNER" },
        select: { id: true },
      });
    },
  };
}

/** The Prisma repository on the client from `db`; database tests pass a test client. */
export function createPrismaProjectRepo(db: DbSource): ProjectRepo {
  return {
    async listForUser(userId, archived) {
      const prisma = await db();
      const memberships = await prisma.membership.findMany({
        where: { userId, project: { archivedAt: archived ? { not: null } : null } },
        select: { role: true, project: { select: projectSelect } },
      });
      return memberships.map((m) => ({ ...m.project, role: m.role }));
    },
    async transaction(fn) {
      const prisma = await db();
      return prisma.$transaction((tx) => fn(prismaProjectWriter(tx)));
    },
    async updateSettings(projectId, settings) {
      const prisma = await db();
      // One UPDATE statement, so the three fields are saved together or not at all.
      const { count } = await prisma.project.updateMany({
        where: { id: projectId },
        data: settings,
      });
      if (count === 0) return null;
      return prisma.project.findUnique({ where: { id: projectId }, select: projectSelect });
    },
    async archive(projectId, at) {
      const prisma = await db();
      await prisma.project.updateMany({
        where: { id: projectId, archivedAt: null },
        data: { archivedAt: at },
      });
      return prisma.project.findUnique({ where: { id: projectId }, select: projectSelect });
    },
  };
}

export const prismaProjectRepo: ProjectRepo = createPrismaProjectRepo(appDb);
