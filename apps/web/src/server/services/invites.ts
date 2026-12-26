// Invite service (design "Invite flow"; Req 3.10, 22.1, 22.3 to 22.11).
//
// The service reads and writes through a small `InviteRepo` interface. Route handlers and the
// `/invite/[token]` page pass the Prisma implementation at the bottom of this file; tests pass
// in-memory implementations. Callers of `createInvite`, `listPendingInvites` and `revokeInvite`
// have already passed the Permission_Guard as Owner of the Project (and, for revoke, the check
// that the Invite belongs to that Project). `showInvite` and `acceptInvite` need only a
// signed-in User.
//
// Only the SHA-256 hex hash of an Invite token is stored. The plaintext token appears once, in
// the Invite_Link of the creation response (Req 3.10, 22.1).
import { createHash, randomBytes } from "node:crypto";
import { normalizeEmail } from "@pinpoint/shared";
import type { CreateInviteInput, Role } from "@pinpoint/shared";
import type { Prisma } from "@/generated/prisma/client";
import { appDb } from "../db-source";
import type { DbSource } from "../db-source";
import { fromDbRole, toDbRole } from "../enum-map";
import type { DbRole } from "../enum-map";
import { InviteEmailMismatch, InviteInvalid, NotFound, Unauthorized } from "../errors";

/** Random bytes in an Invite token (Req 22.1: at least 32). */
export const INVITE_TOKEN_BYTES = 32;

/** Invite lifetime: 7 days after creation (Req 22.1, assumed). */
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Base64url without padding of `INVITE_TOKEN_BYTES` bytes: 43 characters. */
const INVITE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export type InviteRole = CreateInviteInput["role"];

/** An Invite as the Dashboard sees it. Never contains the token or its hash (Req 22.9). */
export type InviteDTO = {
  id: string;
  projectId: string;
  email: string;
  role: Role;
  expiresAt: string;
  createdAt: string;
};

/** The creation response, the only place the Invite_Link appears (Req 22.1). */
export type CreatedInviteDTO = InviteDTO & { inviteLink: string };

/** What a signed-in User sees for a valid Invite_Link (Req 22.11). */
export type InvitePreviewDTO = { projectId: string; projectName: string; role: Role };

/** The result of accepting: the Project and the caller's Role in it after the accept. */
export type AcceptedInviteDTO = { projectId: string; role: Role };

// ---------------------------------------------------------------------------------------------
// Token helpers

/** A new Invite token: `INVITE_TOKEN_BYTES` cryptographically random bytes, base64url. */
export function generateInviteToken(
  random: (size: number) => Uint8Array = (size) => randomBytes(size),
): string {
  return Buffer.from(random(INVITE_TOKEN_BYTES)).toString("base64url");
}

/** Lowercase hex SHA-256 of the token string, the only form that is stored (Req 3.10). */
export function hashInviteToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** True when `token` has the shape `generateInviteToken` produces. */
export function isWellFormedInviteToken(token: string): boolean {
  return INVITE_TOKEN_PATTERN.test(token);
}

/** `<APP_URL>/invite/<token>`; the domain always comes from APP_URL (Req 22.1). */
export function inviteLinkFor(appUrl: string, token: string): string {
  return `${appUrl.replace(/\/+$/, "")}/invite/${encodeURIComponent(token)}`;
}

// ---------------------------------------------------------------------------------------------
// Pure decisions

/** The Invite fields that decide validity. `null` is an Invite that does not exist. */
export type InviteValidityFacts = { acceptedAt: Date | null; expiresAt: Date } | null;

export type InviteClass = "valid" | "invalid";

/**
 * `valid` only for an existing Invite with no accepted timestamp and an expiry later than `now`;
 * missing, accepted and expired Invites are all `invalid` (Req 22.3, 22.6).
 */
export function classifyInvite(invite: InviteValidityFacts, now: Date): InviteClass {
  if (invite === null) return "invalid";
  if (invite.acceptedAt !== null) return "invalid";
  if (invite.expiresAt.getTime() <= now.getTime()) return "invalid";
  return "valid";
}

/** Pending for the Dashboard list: not accepted and not expired (Req 22.9). */
export function isPendingInvite(invite: { acceptedAt: Date | null; expiresAt: Date }, now: Date) {
  return classifyInvite(invite, now) === "valid";
}

export type InviteAcceptFacts = { acceptedAt: Date | null; expiresAt: Date; invitedEmail: string };

/** `invalid` gives 410 with the generic body, `email_mismatch` gives 403. */
export type InviteAcceptDecision = "accept" | "invalid" | "email_mismatch";

/**
 * Decides an accept request. Validity is checked first, so a missing, accepted or expired Invite
 * gives `invalid` whatever the email (Req 22.6). A valid Invite gives `email_mismatch` when the
 * normalized emails differ (Req 22.5), otherwise `accept` (Req 22.3).
 */
export function decideInviteAccept(
  invite: InviteAcceptFacts | null,
  userEmail: string,
  now: Date,
): InviteAcceptDecision {
  if (classifyInvite(invite, now) === "invalid" || invite === null) return "invalid";
  return normalizeEmail(userEmail) === normalizeEmail(invite.invitedEmail)
    ? "accept"
    : "email_mismatch";
}

// ---------------------------------------------------------------------------------------------
// Repository interface

/** A stored Invite with the fields the service needs. */
export type InviteRow = {
  id: string;
  projectId: string;
  invitedEmail: string;
  role: DbRole;
  tokenHash: string;
  expiresAt: Date;
  acceptedAt: Date | null;
  createdAt: Date;
};

export type InviteWithProjectRow = InviteRow & { project: { name: string } };

export type NewInviteRecord = {
  projectId: string;
  invitedEmail: string;
  role: DbRole;
  tokenHash: string;
  expiresAt: Date;
};

/** Reads and writes inside the accept transaction. */
export interface InviteAcceptTx {
  /** The User's stored email, or null when there is no such User. */
  userEmail(userId: string): Promise<string | null>;
  /** The Invite with this token hash, locked until the transaction ends (`FOR UPDATE`). */
  lockInviteByTokenHash(tokenHash: string): Promise<InviteRow | null>;
  /**
   * Creates the Membership with `role`, or keeps an existing Membership and its Role unchanged
   * (Req 22.7). Returns the Role the User holds afterwards.
   */
  upsertMembership(projectId: string, userId: string, role: DbRole): Promise<DbRole>;
  markAccepted(inviteId: string, at: Date): Promise<void>;
}

export interface InviteRepo {
  createInvite(record: NewInviteRecord): Promise<InviteRow>;
  /** Invites of the Project; the Prisma implementation already filters to pending at `now`. */
  listForProject(projectId: string, now: Date): Promise<InviteRow[]>;
  /** Deletes the Invite of that Project; false when there is none. */
  deleteInvite(projectId: string, inviteId: string): Promise<boolean>;
  findByTokenHash(tokenHash: string): Promise<InviteWithProjectRow | null>;
  /** Runs `fn` in one transaction; a thrown error rolls every write back. */
  acceptTransaction<T>(fn: (tx: InviteAcceptTx) => Promise<T>): Promise<T>;
}

// ---------------------------------------------------------------------------------------------
// Service functions

export function toInviteDTO(row: InviteRow): InviteDTO {
  return {
    id: row.id,
    projectId: row.projectId,
    email: row.invitedEmail,
    role: fromDbRole(row.role),
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}

export type CreateInviteOptions = {
  appUrl: string;
  now: Date;
  /** Token source; tests may pass a deterministic one. Defaults to `generateInviteToken()`. */
  newToken?: () => string;
};

/**
 * Creates an Invite with the normalized email, a fresh random token stored only as its hash and
 * an expiry 7 days after `now`, and returns the Invite_Link once (Req 22.1). `CreateInviteInput`
 * has already rejected malformed or long emails and the Owner Role (Req 22.10).
 */
export async function createInvite(
  repo: InviteRepo,
  projectId: string,
  input: CreateInviteInput,
  options: CreateInviteOptions,
): Promise<CreatedInviteDTO> {
  const token = (options.newToken ?? (() => generateInviteToken()))();
  const row = await repo.createInvite({
    projectId,
    invitedEmail: normalizeEmail(input.email),
    role: toDbRole(input.role),
    tokenHash: hashInviteToken(token),
    expiresAt: new Date(options.now.getTime() + INVITE_TTL_MS),
  });
  return { ...toInviteDTO(row), inviteLink: inviteLinkFor(options.appUrl, token) };
}

/** Pending Invites of the Project, newest first (Req 22.9). */
export async function listPendingInvites(
  repo: InviteRepo,
  projectId: string,
  now: Date,
): Promise<InviteDTO[]> {
  const rows = await repo.listForProject(projectId, now);
  return rows
    .filter((row) => row.projectId === projectId && isPendingInvite(row, now))
    .sort((a, b) => {
      const byTime = b.createdAt.getTime() - a.createdAt.getTime();
      if (byTime !== 0) return byTime;
      return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
    })
    .map(toInviteDTO);
}

/** Deletes the Invite, so its Invite_Link becomes invalid (Req 22.8). */
export async function revokeInvite(
  repo: InviteRepo,
  projectId: string,
  inviteId: string,
): Promise<void> {
  if (!(await repo.deleteInvite(projectId, inviteId))) throw new NotFound();
}

/** The hash to look up, or null for a token that cannot match any Invite. */
function lookupHash(token: string): string | null {
  return isWellFormedInviteToken(token) ? hashInviteToken(token) : null;
}

/**
 * The Project name and Role of a valid Invite (Req 22.11). Creates nothing. Every invalid case
 * throws the same `InviteInvalid` (Req 22.6).
 */
export async function showInvite(
  repo: InviteRepo,
  token: string,
  now: Date,
): Promise<InvitePreviewDTO> {
  const hash = lookupHash(token);
  const invite = hash === null ? null : await repo.findByTokenHash(hash);
  if (invite === null || classifyInvite(invite, now) === "invalid") throw new InviteInvalid();
  return {
    projectId: invite.projectId,
    projectName: invite.project.name,
    role: fromDbRole(invite.role),
  };
}

/**
 * Accepts the Invite for the signed-in User in one transaction (Req 22.3): locks the Invite row,
 * re-checks validity (410, Req 22.6) before the email (403, Req 22.5), then creates the
 * Membership or keeps the existing one and its Role (Req 22.7) and sets the accepted timestamp.
 */
export async function acceptInvite(
  repo: InviteRepo,
  userId: string,
  token: string,
  now: Date,
): Promise<AcceptedInviteDTO> {
  const hash = lookupHash(token);
  if (hash === null) throw new InviteInvalid();
  return repo.acceptTransaction(async (tx) => {
    // `getCurrentUser()` already requires an existing User; a missing one is unauthenticated.
    const userEmail = await tx.userEmail(userId);
    if (userEmail === null) throw new Unauthorized();
    const invite = await tx.lockInviteByTokenHash(hash);
    const decision = decideInviteAccept(invite, userEmail, now);
    if (decision === "invalid" || invite === null) throw new InviteInvalid();
    if (decision === "email_mismatch") throw new InviteEmailMismatch();
    const role = await tx.upsertMembership(invite.projectId, userId, invite.role);
    await tx.markAccepted(invite.id, now);
    return { projectId: invite.projectId, role: fromDbRole(role) };
  });
}

// ---------------------------------------------------------------------------------------------
// Prisma implementation

const inviteSelect = {
  id: true,
  projectId: true,
  invitedEmail: true,
  role: true,
  tokenHash: true,
  expiresAt: true,
  acceptedAt: true,
  createdAt: true,
} as const satisfies Prisma.InviteSelect;

/** The accept-transaction operations on `tx`; exported for database tests. */
export function prismaInviteAcceptTx(tx: Prisma.TransactionClient): InviteAcceptTx {
  return {
    async userEmail(userId) {
      const user = await tx.user.findUnique({ where: { id: userId }, select: { email: true } });
      return user?.email ?? null;
    },
    async lockInviteByTokenHash(tokenHash) {
      // Row lock: a second accept of the same Invite waits here, then sees `acceptedAt` set.
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "Invite" WHERE "tokenHash" = ${tokenHash} FOR UPDATE`;
      const id = locked[0]?.id;
      if (id === undefined) return null;
      return tx.invite.findUnique({ where: { id }, select: inviteSelect });
    },
    async upsertMembership(projectId, userId, role) {
      // `update: {}` keeps an existing Membership and its Role (Req 22.7).
      const membership = await tx.membership.upsert({
        where: { projectId_userId: { projectId, userId } },
        create: { projectId, userId, role },
        update: {},
        select: { role: true },
      });
      return membership.role;
    },
    async markAccepted(inviteId, at) {
      await tx.invite.update({
        where: { id: inviteId },
        data: { acceptedAt: at },
        select: { id: true },
      });
    },
  };
}

/** The Prisma repository on the client from `db`; database tests pass a test client. */
export function createPrismaInviteRepo(db: DbSource): InviteRepo {
  return {
    async createInvite(record) {
      const prisma = await db();
      return prisma.invite.create({ data: record, select: inviteSelect });
    },
    async listForProject(projectId, now) {
      const prisma = await db();
      return prisma.invite.findMany({
        where: { projectId, acceptedAt: null, expiresAt: { gt: now } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: inviteSelect,
      });
    },
    async deleteInvite(projectId, inviteId) {
      const prisma = await db();
      const { count } = await prisma.invite.deleteMany({ where: { id: inviteId, projectId } });
      return count > 0;
    },
    async findByTokenHash(tokenHash) {
      const prisma = await db();
      return prisma.invite.findUnique({
        where: { tokenHash },
        select: { ...inviteSelect, project: { select: { name: true } } },
      });
    },
    async acceptTransaction(fn) {
      const prisma = await db();
      return prisma.$transaction((tx) => fn(prismaInviteAcceptTx(tx)));
    },
  };
}

export const prismaInviteRepo: InviteRepo = createPrismaInviteRepo(appDb);
