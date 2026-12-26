// In-memory `ProjectRepo` for service and route tests. Transactions apply all their writes or
// none, and `readMembership` reads the same tables, so the Permission_Guard sees archive state.
import { randomUUID } from "node:crypto";
import type { DbRole } from "@/server/enum-map";
import type { MembershipReader } from "@/server/guard";
import type { ProjectRepo, ProjectRow, ProjectWriter } from "@/server/services/projects";

export type MemoryMembership = { projectId: string; userId: string; role: DbRole };

export type MemoryProjectRepo = ProjectRepo & {
  projects: (ProjectRow & { ownerId: string })[];
  memberships: MemoryMembership[];
  transactions: number;
  /** When set, `createOwnerMembership` throws this error inside the transaction. */
  membershipFailure: unknown;
  readMembership: MembershipReader;
};

export function memoryProjectRepo(clock: () => Date = () => new Date()): MemoryProjectRepo {
  const copy = (row: ProjectRow): ProjectRow => ({
    id: row.id,
    name: row.name,
    baseUrl: row.baseUrl,
    allowedOrigins: [...row.allowedOrigins],
    archivedAt: row.archivedAt,
    createdAt: row.createdAt,
  });

  const repo: MemoryProjectRepo = {
    projects: [],
    memberships: [],
    transactions: 0,
    membershipFailure: undefined,

    async listForUser(userId, archived) {
      return repo.memberships.flatMap((m) => {
        const project = repo.projects.find((p) => p.id === m.projectId);
        if (m.userId !== userId || !project || (project.archivedAt !== null) !== archived) {
          return [];
        }
        return [{ ...copy(project), role: m.role }];
      });
    },

    async transaction<T>(fn: (tx: ProjectWriter) => Promise<T>): Promise<T> {
      repo.transactions += 1;
      const projects = [...repo.projects];
      const memberships = [...repo.memberships];
      const writer: ProjectWriter = {
        async createProject(record) {
          const row = {
            ...record,
            allowedOrigins: [...record.allowedOrigins],
            id: randomUUID(),
            archivedAt: null,
            createdAt: clock(),
          };
          projects.push(row);
          return copy(row);
        },
        async createOwnerMembership(projectId, userId) {
          if (repo.membershipFailure !== undefined) throw repo.membershipFailure;
          if (!projects.some((p) => p.id === projectId)) throw new Error("foreign key: project");
          memberships.push({ projectId, userId, role: "OWNER" });
        },
      };
      const result = await fn(writer);
      repo.projects = projects;
      repo.memberships = memberships;
      return result;
    },

    async updateSettings(projectId, settings) {
      const index = repo.projects.findIndex((p) => p.id === projectId);
      const current = repo.projects[index];
      if (!current) return null;
      const next = { ...current, ...settings, allowedOrigins: [...settings.allowedOrigins] };
      repo.projects[index] = next;
      return copy(next);
    },

    async archive(projectId, at) {
      const project = repo.projects.find((p) => p.id === projectId);
      if (!project) return null;
      if (project.archivedAt === null) project.archivedAt = at;
      return copy(project);
    },

    async readMembership(projectId, userId) {
      const m = repo.memberships.find((x) => x.projectId === projectId && x.userId === userId);
      const project = repo.projects.find((p) => p.id === projectId);
      return m && project
        ? { role: m.role, project: { id: project.id, archivedAt: project.archivedAt } }
        : null;
    },
  };
  return repo;
}
