// Reads for the Dashboard pages (design "Dashboard and Review_Workspace pages"; Req 5.8, 24.1,
// 24.3, 24.8).
//
// Server Components call these directly with the Session User; they do not fetch the app's own
// API. Every call reads the database at request time, so a change made since the previous load
// shows on the next one (Req 24.8). The caller of `findProject` and `loadStatusCounts` has
// already checked the User's Membership of the Project.
import type { Status } from "@pinpoint/shared";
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
import { fromDbRole, fromDbStatus, toDbStatus } from "../enum-map";
import type { ProjectRow } from "./projects";

export interface DashboardRepo {
  /** The User's Projects with their Open Feedback counts, and the User's Memberships of them. */
  listMemberProjects(
    userId: string,
    archived: boolean,
  ): Promise<{ projects: ProjectListProject[]; memberships: ProjectListMembership[] }>;
  findProject(projectId: string): Promise<ProjectRow | null>;
  /** The Status of every Feedback of the Project, Unlocated_Feedback included. */
  listFeedbackStatuses(projectId: string): Promise<Status[]>;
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

/** Total and per-Status Feedback counts of the Project (Req 24.3). */
export async function loadStatusCounts(
  repo: DashboardRepo,
  projectId: string,
): Promise<StatusCounts> {
  const statuses = await repo.listFeedbackStatuses(projectId);
  return countByStatus(statuses.map((status) => ({ status })));
}

/** The Prisma repository on the client from `db`; database tests pass a test client. */
export function createPrismaDashboardRepo(db: DbSource): DashboardRepo {
  return {
    async listMemberProjects(userId, archived) {
      const prisma = await db();
      // One query: the Memberships, their Projects and the Open count per Page.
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
                  _count: { select: { feedback: { where: { status: toDbStatus("Open") } } } },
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
        where: { page: { projectId } },
        select: { status: true },
      });
      return rows.map((row) => fromDbStatus(row.status));
    },
  };
}

export const prismaDashboardRepo: DashboardRepo = createPrismaDashboardRepo(appDb);
