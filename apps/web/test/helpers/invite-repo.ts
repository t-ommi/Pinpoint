// In-memory `InviteRepo` for service and route tests. `acceptTransaction` snapshots the tables
// and restores them when the callback throws, so a failed accept leaves no partial write, like
// the Prisma transaction. Every created record is kept so tests can assert what was stored.
import { randomUUID } from "node:crypto";
import type { DbRole } from "@/server/enum-map";
import type { InviteRepo, InviteRow, NewInviteRecord } from "@/server/services/invites";

export type MemoryMembership = { projectId: string; userId: string; role: DbRole };

export type MemoryInviteRepo = InviteRepo & {
  invites: InviteRow[];
  memberships: MemoryMembership[];
  created: NewInviteRecord[];
  /** Token hashes passed to `lockInviteByTokenHash`, in call order. */
  locked: string[];
};

/** `projects` maps Project IDs to names; `users` maps User IDs to stored emails. */
export function memoryInviteRepo(
  projects: Record<string, string>,
  users: Record<string, string>,
  newId: () => string = randomUUID,
  createdAt: () => Date = () => new Date(),
): MemoryInviteRepo {
  const repo: MemoryInviteRepo = {
    invites: [],
    memberships: [],
    created: [],
    locked: [],

    async createInvite(record) {
      repo.created.push(record);
      if (!(record.projectId in projects)) throw new Error("foreign key: project");
      if (repo.invites.some((i) => i.tokenHash === record.tokenHash)) throw new Error("unique");
      const row: InviteRow = { id: newId(), ...record, acceptedAt: null, createdAt: createdAt() };
      repo.invites.push(row);
      return { ...row };
    },

    async listForProject(projectId) {
      // Deliberately unfiltered by state, so the service's own pending filter is exercised.
      return repo.invites.filter((i) => i.projectId === projectId).map((i) => ({ ...i }));
    },

    async deleteInvite(projectId, inviteId) {
      const before = repo.invites.length;
      repo.invites = repo.invites.filter((i) => !(i.id === inviteId && i.projectId === projectId));
      return repo.invites.length < before;
    },

    async findByTokenHash(tokenHash) {
      const invite = repo.invites.find((i) => i.tokenHash === tokenHash);
      if (invite === undefined) return null;
      return { ...invite, project: { name: projects[invite.projectId] ?? "" } };
    },

    async acceptTransaction(fn) {
      const invites = repo.invites.map((i) => ({ ...i }));
      const memberships = repo.memberships.map((m) => ({ ...m }));
      try {
        return await fn({
          async userEmail(userId) {
            return users[userId] ?? null;
          },
          async lockInviteByTokenHash(tokenHash) {
            repo.locked.push(tokenHash);
            const invite = repo.invites.find((i) => i.tokenHash === tokenHash);
            return invite === undefined ? null : { ...invite };
          },
          async upsertMembership(projectId, userId, role) {
            const existing = repo.memberships.find(
              (m) => m.projectId === projectId && m.userId === userId,
            );
            if (existing !== undefined) return existing.role;
            repo.memberships.push({ projectId, userId, role });
            return role;
          },
          async markAccepted(inviteId, at) {
            const invite = repo.invites.find((i) => i.id === inviteId);
            if (invite === undefined) throw new Error("not found: invite");
            invite.acceptedAt = at;
          },
        });
      } catch (err) {
        repo.invites = invites;
        repo.memberships = memberships;
        throw err;
      }
    },
  };
  return repo;
}
