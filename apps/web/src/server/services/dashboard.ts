// Reads for the Dashboard pages (design "Dashboard and Review_Workspace pages"; Req 5.8, 24.1,
// 24.3, 24.8).
//
// Server Components call these directly with the Session User; they do not fetch the app's own
// API. Every call reads the database at request time, so a change made since the previous load
// shows on the next one (Req 24.8, 8.6). The caller of `findProject`, `loadStatusCounts` and
// `loadUrgent` has already checked the User's Membership of the Project.
//
// Deleted_Items (deletedAt not null) are left out of every count and list here (Req 13.7).
import { STATUSES } from "@pinpoint/shared";
import type { Category, Priority, Status } from "@pinpoint/shared";
import { countByStatus } from "@/lib/feedback-counts";
import type { StatusCounts } from "@/lib/feedback-counts";
import { buildProjectList } from "@/lib/project-list";
import type {
  ProjectListItem,
  ProjectListMembership,
  ProjectListProject,
} from "@/lib/project-list";
import { appDb } from "../db-source";
import type { DbSource } from "../db-source";
import {
  fromDbCategory,
  fromDbPriority,
  fromDbRole,
  fromDbStatus,
  toDbPriority,
  toDbStatus,
} from "../enum-map";
import type { ProjectRow } from "./projects";

/** The Statuses listed in the Urgent_Section: Open and In progress (Req 8.1). */
export const URGENT_STATUSES: readonly Status[] = STATUSES.filter((s) => s !== "Resolved");

/** The default number of items in the Urgent_Section (Req 8.1, assumed 10). */
export const URGENT_LIMIT = 10;

/** A Feedback as the Urgent_Section needs it (Req 8.2). */
export interface UrgentItem {
  id: string;
  title: string;
  status: Status;
  category: Category;
  /** The Canonical_URL of the Feedback's Page. */
  pageUrl: string;
  authorName: string;
  createdAt: Date;
}

/** A Feedback the repository returns for `selectUrgent` to filter and order. */
export interface UrgentCandidate extends UrgentItem {
  priority: Priority;
  deletedAt: Date | null;
}

export interface UrgentSection {
  /** All Visible_Feedback with Priority Urgent and Status Open or In progress (Req 8.3). */
  total: number;
  /** The newest `limit` of them, newest first (Req 8.1). */
  items: UrgentItem[];
}

export interface DashboardRepo {
  /** The User's Projects with their Open Visible_Feedback counts, and the User's Memberships. */
  listMemberProjects(
    userId: string,
    archived: boolean,
  ): Promise<{ projects: ProjectListProject[]; memberships: ProjectListMembership[] }>;
  findProject(projectId: string): Promise<ProjectRow | null>;
  /** The Status of every Visible_Feedback of the Project, Unlocated_Feedback included. */
  listFeedbackStatuses(projectId: string): Promise<Status[]>;
  /** Visible_Feedback of the Project with Priority Urgent and Status Open or In progress. */
  listUrgentCandidates(projectId: string): Promise<UrgentCandidate[]>;
}

/** The `/projects` list: active Projects by default, archived ones with `archived` (Req 5.8). */
export async function loadProjectList(
  repo: DashboardRepo,
  userId: string,
  archived: boolean,
): Promise<ProjectListItem[]> {
  const { projects, memberships } = await repo.listMemberProjects(userId, archived);
  return buildProjectList(userId, projects, memberships, { archived });
}

/** Total and per-Status Visible_Feedback counts of the Project (Req 24.3, 13.7). */
export async function loadStatusCounts(
  repo: DashboardRepo,
  projectId: string,
): Promise<StatusCounts> {
  const statuses = await repo.listFeedbackStatuses(projectId);
  return countByStatus(statuses.map((status) => ({ status })));
}

/**
 * The Urgent_Section selection (Req 8.1, 8.3): Visible_Feedback with Priority Urgent and Status
 * Open or In progress, newest first by createdAt (id descending on ties), at most `limit` items.
 * `total` counts every matching item, not only the listed ones.
 */
export function selectUrgent(
  candidates: readonly UrgentCandidate[],
  limit: number = URGENT_LIMIT,
): UrgentSection {
  const matching = candidates
    .filter(
      (c) => c.deletedAt === null && c.priority === "Urgent" && URGENT_STATUSES.includes(c.status),
    )
    .sort(
      (a, b) =>
        b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
    );
  const items = matching
    .slice(0, Math.max(0, limit))
    .map(({ id, title, status, category, pageUrl, authorName, createdAt }) => ({
      id,
      title,
      status,
      category,
      pageUrl,
      authorName,
      createdAt,
    }));
  return { total: matching.length, items };
}

/** The Urgent_Section of the Project, computed from the stored data now (Req 8.1, 8.3, 8.6). */
export async function loadUrgent(
  repo: DashboardRepo,
  projectId: string,
  limit: number = URGENT_LIMIT,
): Promise<UrgentSection> {
  return selectUrgent(await repo.listUrgentCandidates(projectId), limit);
}

/** The Prisma repository on the client from `db`; database tests pass a test client. */
export function createPrismaDashboardRepo(db: DbSource): DashboardRepo {
  return {
    async listMemberProjects(userId, archived) {
      const prisma = await db();
      // One query: the Memberships, their Projects and the Open Visible_Feedback count per Page.
      const rows = await prisma.membership.findMany({
        where: { userId, project: { archivedAt: archived ? { not: null } : null } },
        select: {
          role: true,
          project: {
            select: {
              id: true,
              name: true,
              baseUrl: true,
              archivedAt: true,
              pages: {
                select: {
                  _count: {
                    select: {
                      feedback: { where: { status: toDbStatus("Open"), deletedAt: null } },
                    },
                  },
                },
              },
            },
          },
        },
      });
      return {
        projects: rows.map(({ project }) => ({
          id: project.id,
          name: project.name,
          baseUrl: project.baseUrl,
          archivedAt: project.archivedAt,
          openCount: project.pages.reduce((sum, page) => sum + page._count.feedback, 0),
        })),
        memberships: rows.map((row) => ({
          projectId: row.project.id,
          userId,
          role: fromDbRole(row.role),
        })),
      };
    },
    async findProject(projectId) {
      const prisma = await db();
      return prisma.project.findUnique({
        where: { id: projectId },
        select: {
          id: true,
          name: true,
          baseUrl: true,
          allowedOrigins: true,
          archivedAt: true,
          createdAt: true,
        },
      });
    },
    async listFeedbackStatuses(projectId) {
      const prisma = await db();
      const rows = await prisma.feedback.findMany({
        where: { page: { projectId }, deletedAt: null },
        select: { status: true },
      });
      return rows.map((row) => fromDbStatus(row.status));
    },
    async listUrgentCandidates(projectId) {
      const prisma = await db();
      const rows = await prisma.feedback.findMany({
        where: {
          page: { projectId },
          deletedAt: null,
          priority: toDbPriority("Urgent"),
          status: { in: URGENT_STATUSES.map(toDbStatus) },
        },
        select: {
          id: true,
          title: true,
          status: true,
          category: true,
          priority: true,
          createdAt: true,
          deletedAt: true,
          page: { select: { canonicalUrl: true } },
          author: { select: { name: true } },
        },
      });
      return rows.map((row) => ({
        id: row.id,
        title: row.title,
        status: fromDbStatus(row.status),
        category: fromDbCategory(row.category),
        priority: fromDbPriority(row.priority),
        pageUrl: row.page.canonicalUrl,
        authorName: row.author.name,
        createdAt: row.createdAt,
        deletedAt: row.deletedAt,
      }));
    },
  };
}

export const prismaDashboardRepo: DashboardRepo = createPrismaDashboardRepo(appDb);
