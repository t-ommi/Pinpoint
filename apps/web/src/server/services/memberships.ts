// Membership service (design "Membership management"; Req 23.1 to 23.8).
//
// The service reads and writes through a small `MembershipRepo` interface. Route handlers and
// the settings page pass the Prisma implementation at the bottom of this file; tests pass
// in-memory implementations. Callers have already passed the Permission_Guard as Owner of the
// Project and, for a Role change or removal, the check that the Membership belongs to that
// Project (Req 23.7, 23.8).
//
// Role changes and removals run in one transaction that first locks the Project row
// (`SELECT ... FOR UPDATE`). That serializes every Membership change of one Project, so two
// concurrent requests cannot both pass the last-Owner check (Req 23.4). Removing a Membership
// never touches Feedback or Replies: they reference the User, not the Membership (Req 23.3).
import type { Role } from "@pinpoint/shared";
import type { Prisma } from "@/generated/prisma/client";
import { appDb } from "../db-source";
import type { DbSource } from "../db-source";
import { fromDbRole, toDbRole } from "../enum-map";
import type { DbRole } from "../enum-map";
import { LastOwner, NotFound } from "../errors";

/** A Membership as the settings page sees it (Req 23.1). */
export type MembershipDTO = {
  id: string;
  projectId: string;
  userId: string;
  name: string;
  email: string;
  role: Role;
  createdAt: string;
};

// ---------------------------------------------------------------------------------------------
// Pure decision

/** One Membership of the Project as the last-Owner check sees it. */
export type MembershipRoleFact = { id: string; role: Role };

/** A requested change to one Membership. */
export type MembershipChange =
  | { kind: "changeRole"; membershipId: string; role: Role }
  | { kind: "remove"; membershipId: string };

/** The Memberships after `change`. A change naming no Membership in the list changes nothing. */
export function applyMembershipChange(
  memberships: readonly MembershipRoleFact[],
  change: MembershipChange,
): MembershipRoleFact[] {
  if (change.kind === "remove") return memberships.filter((m) => m.id !== change.membershipId);
  return memberships.map((m) => (m.id === change.membershipId ? { ...m, role: change.role } : m));
}

/** True exactly when applying `change` leaves the Project with zero Owners (Req 23.4). */
export function wouldLeaveNoOwner(
  memberships: readonly MembershipRoleFact[],
  change: MembershipChange,
): boolean {
  return !applyMembershipChange(memberships, change).some((m) => m.role === "Owner");
}

// ---------------------------------------------------------------------------------------------
// Repository interface

/** A stored Membership with its User's name and email. */
export type MembershipRecord = {
  id: string;
  projectId: string;
  userId: string;
  role: DbRole;
  createdAt: Date;
  user: { name: string; email: string };
};

/** Reads and writes inside the change transaction. */
export interface MembershipChangeTx {
  /** Locks the Project row until the transaction ends (`FOR UPDATE`); false when it is missing. */
  lockProject(projectId: string): Promise<boolean>;
  /** Every Membership of the Project with its Role, read after the lock. */
  listRoles(projectId: string): Promise<{ id: string; role: DbRole }[]>;
  /** Sets the Role of the Membership of that Project; null when there is none. */
  updateRole(
    projectId: string,
    membershipId: string,
    role: DbRole,
  ): Promise<MembershipRecord | null>;
  /** Deletes the Membership of that Project only; false when there is none. */
  deleteMembership(projectId: string, membershipId: string): Promise<boolean>;
}

export interface MembershipRepo {
  /** Every Membership of the Project with its User. */
  listForProject(projectId: string): Promise<MembershipRecord[]>;
  /** Runs `fn` in one transaction; a thrown error rolls every write back. */
  changeTransaction<T>(fn: (tx: MembershipChangeTx) => Promise<T>): Promise<T>;
}

// ---------------------------------------------------------------------------------------------
// Service functions

export function toMembershipDTO(row: MembershipRecord): MembershipDTO {
  return {
    id: row.id,
    projectId: row.projectId,
    userId: row.userId,
    name: row.user.name,
    email: row.user.email,
    role: fromDbRole(row.role),
    createdAt: row.createdAt.toISOString(),
  };
}

/** Every Membership of the Project, one row each, oldest first (Req 23.1). */
export async function listMemberships(
  repo: MembershipRepo,
  projectId: string,
): Promise<MembershipDTO[]> {
  const rows = await repo.listForProject(projectId);
  return rows
    .filter((row) => row.projectId === projectId)
    .sort((a, b) => {
      const byTime = a.createdAt.getTime() - b.createdAt.getTime();
      if (byTime !== 0) return byTime;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    })
    .map(toMembershipDTO);
}

/**
 * Locks the Project, reads its Memberships and rejects with the Not_Found_Response when the
 * Membership is not in the Project (Req 23.7), or with 409 when the change would leave no Owner
 * (Req 23.4). Nothing is written before both checks pass.
 */
async function checkChange(
  tx: MembershipChangeTx,
  projectId: string,
  change: MembershipChange,
): Promise<void> {
  if (!(await tx.lockProject(projectId))) throw new NotFound();
  const memberships = (await tx.listRoles(projectId)).map((m) => ({
    id: m.id,
    role: fromDbRole(m.role),
  }));
  if (!memberships.some((m) => m.id === change.membershipId)) throw new NotFound();
  if (wouldLeaveNoOwner(memberships, change)) throw new LastOwner();
}

/**
 * Sets the Membership Role and returns the updated Membership (Req 23.2). The Permission_Guard
 * reads Membership on every request, so the new Role applies to the next one. `ChangeRoleInput`
 * has already rejected Role values other than Owner, Member and Reviewer (Req 23.6).
 */
export async function changeMembershipRole(
  repo: MembershipRepo,
  projectId: string,
  membershipId: string,
  role: Role,
): Promise<MembershipDTO> {
  return repo.changeTransaction(async (tx) => {
    await checkChange(tx, projectId, { kind: "changeRole", membershipId, role });
    const updated = await tx.updateRole(projectId, membershipId, toDbRole(role));
    if (updated === null) throw new NotFound();
    return toMembershipDTO(updated);
  });
}

/**
 * Deletes the Membership, so every later request by that User for the Project gets the
 * Not_Found_Response (Req 23.3). The User's Feedback and Replies stay.
 */
export async function removeMembership(
  repo: MembershipRepo,
  projectId: string,
  membershipId: string,
): Promise<void> {
  await repo.changeTransaction(async (tx) => {
    await checkChange(tx, projectId, { kind: "remove", membershipId });
    if (!(await tx.deleteMembership(projectId, membershipId))) throw new NotFound();
  });
}

// ---------------------------------------------------------------------------------------------
// Prisma implementation

const membershipSelect = {
  id: true,
  projectId: true,
  userId: true,
  role: true,
  createdAt: true,
  user: { select: { name: true, email: true } },
} as const satisfies Prisma.MembershipSelect;

/** The change-transaction operations on `tx`; exported for database tests. */
export function prismaMembershipChangeTx(tx: Prisma.TransactionClient): MembershipChangeTx {
  return {
    async lockProject(projectId) {
      // Row lock: a concurrent change for the same Project waits here, then counts Owners again.
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "Project" WHERE "id" = ${projectId}::uuid FOR UPDATE`;
      return locked.length > 0;
    },
    async listRoles(projectId) {
      return tx.membership.findMany({ where: { projectId }, select: { id: true, role: true } });
    },
    async updateRole(projectId, membershipId, role) {
      const { count } = await tx.membership.updateMany({
        where: { id: membershipId, projectId },
        data: { role },
      });
      if (count === 0) return null;
      return tx.membership.findUnique({ where: { id: membershipId }, select: membershipSelect });
    },
    async deleteMembership(projectId, membershipId) {
      const { count } = await tx.membership.deleteMany({ where: { id: membershipId, projectId } });
      return count > 0;
    },
  };
}

/** The Prisma repository on the client from `db`; database tests pass a test client. */
export function createPrismaMembershipRepo(db: DbSource): MembershipRepo {
  return {
    async listForProject(projectId) {
      const prisma = await db();
      return prisma.membership.findMany({
        where: { projectId },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: membershipSelect,
      });
    },
    async changeTransaction(fn) {
      const prisma = await db();
      return prisma.$transaction((tx) => fn(prismaMembershipChangeTx(tx)));
    },
  };
}

export const prismaMembershipRepo: MembershipRepo = createPrismaMembershipRepo(appDb);
