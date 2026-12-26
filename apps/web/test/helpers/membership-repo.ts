// In-memory `MembershipRepo` for service and route tests. `changeTransaction` snapshots the
// Memberships and restores them when the callback throws, so a rejected change leaves no partial
// write, like the Prisma transaction. Feedback and Replies reference User IDs only, so tests can
// check that removing a Membership leaves them in place.
import type { DbRole } from "@/server/enum-map";
import type { MembershipRecord, MembershipRepo } from "@/server/services/memberships";

export type MemoryMember = {
  id: string;
  projectId: string;
  userId: string;
  role: DbRole;
  createdAt: Date;
};

export type MemoryAuthored = { id: string; projectId: string; authorId: string };

export type MemoryMembershipRepo = MembershipRepo & {
  memberships: MemoryMember[];
  feedback: MemoryAuthored[];
  replies: MemoryAuthored[];
  /** Project IDs passed to `lockProject`, in call order. */
  locked: string[];
};

/** `projects` lists existing Project IDs; `users` maps User IDs to name and email. */
export function memoryMembershipRepo(
  projects: readonly string[],
  users: Record<string, { name: string; email: string }>,
): MemoryMembershipRepo {
  const record = (m: MemoryMember): MembershipRecord => {
    const user = users[m.userId];
    if (user === undefined) throw new Error("foreign key: user");
    return { ...m, user: { ...user } };
  };

  const repo: MemoryMembershipRepo = {
    memberships: [],
    feedback: [],
    replies: [],
    locked: [],

    async listForProject(projectId) {
      return repo.memberships.filter((m) => m.projectId === projectId).map(record);
    },

    async changeTransaction(fn) {
      const snapshot = repo.memberships.map((m) => ({ ...m }));
      try {
        return await fn({
          async lockProject(projectId) {
            repo.locked.push(projectId);
            return projects.includes(projectId);
          },
          async listRoles(projectId) {
            return repo.memberships
              .filter((m) => m.projectId === projectId)
              .map((m) => ({ id: m.id, role: m.role }));
          },
          async updateRole(projectId, membershipId, role) {
            const m = repo.memberships.find(
              (x) => x.id === membershipId && x.projectId === projectId,
            );
            if (m === undefined) return null;
            m.role = role;
            return record(m);
          },
          async deleteMembership(projectId, membershipId) {
            const before = repo.memberships.length;
            repo.memberships = repo.memberships.filter(
              (m) => !(m.id === membershipId && m.projectId === projectId),
            );
            return repo.memberships.length < before;
          },
        });
      } catch (err) {
        repo.memberships = snapshot;
        throw err;
      }
    },
  };
  return repo;
}
