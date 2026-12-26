// Permission_Guard (design "Permission_Guard"; Req 5.7, 6.4 to 6.8, 6.10, 6.13, 8.3 to 8.5).
//
// The order of checks is fixed and decided by the pure `decideAccess`:
//
//   1. No valid Session or Review_Token                       -> 401 (Req 6.10)
//   2. No Membership of the path Project, or no such Project  -> Not_Found_Response (Req 6.5)
//   3. Referenced resource missing or in another Project      -> Not_Found_Response (Req 6.7, 6.8)
//   4. Role below the operation minimum                       -> 403 (Req 6.6)
//   5. Write on an archived Project                           -> 409 (Req 5.7)
//
// Only the first failed check is reported (Req 6.13). Membership is read at request time for
// every request, Review_Token requests included, so removals and Role changes apply at once
// (Req 8.5). Resources are read only after the Membership check passes, so a non-member causes
// no read of Page, Feedback, Reply or Invite data (Req 6.4, 6.5).
import { UuidSchema, roleMeets } from "@pinpoint/shared";
import type { Operation, Role } from "@pinpoint/shared";
import { appDb } from "./db-source";
import type { DbSource } from "./db-source";
import { fromDbRole } from "./enum-map";
import type { DbRole } from "./enum-map";
import { Forbidden, NotFound, ProjectArchived, Unauthorized } from "./errors";
import type { ApiError } from "./errors";
import { verifyReviewToken } from "./review-token";
import type { ReviewTokenOptions } from "./review-token";

export type Principal = {
  userId: string;
  via: "session" | "review-token";
  /** Project ID from the Review_Token; set only when `via` is "review-token". */
  tokenProjectId?: string;
};

export type MemberContext = {
  projectId: string;
  role: Role;
  archived: boolean;
};

// ---------------------------------------------------------------------------------------------
// Pure decision

/** What the guard knows about one request when it decides. */
export type AccessFacts = {
  /** A valid Session or Review_Token was presented. */
  authenticated: boolean;
  /** The User's current Role in the path Project; null for no Membership or no Project. */
  role: Role | null;
  /**
   * False when a referenced Page, Feedback, Reply, Invite or Membership is missing or belongs
   * to another Project. True when the request references no such resource.
   */
  resourceInProject: boolean;
  /** Minimum Role for the operation (`PERMISSIONS[op]`). */
  minRole: Role;
  /** The operation writes data that an archived Project keeps read-only. Defaults to false. */
  write?: boolean;
  /** The path Project is archived. Defaults to false. */
  archived?: boolean;
};

export type AccessDecision =
  "allowed" | "unauthorized" | "not_found" | "forbidden" | "project_archived";

/** Applies the checks in the fixed order and returns the first failure, or "allowed". */
export function decideAccess(facts: AccessFacts): AccessDecision {
  if (!facts.authenticated) return "unauthorized";
  if (facts.role === null || !facts.resourceInProject) return "not_found";
  if (!roleMeets(facts.role, facts.minRole)) return "forbidden";
  if (facts.write === true && facts.archived === true) return "project_archived";
  return "allowed";
}

/** The typed error for a failed decision. */
export function accessError(decision: Exclude<AccessDecision, "allowed">): ApiError {
  switch (decision) {
    case "unauthorized":
      return new Unauthorized();
    case "not_found":
      return new NotFound();
    case "forbidden":
      return new Forbidden();
    case "project_archived":
      return new ProjectArchived();
  }
}

/**
 * Operations rejected with 409 while the Project is archived: Feedback, Reply and Review_Token
 * creation (Req 5.7), plus reattach and Status changes so archived Projects stay read-only
 * (design "Route handlers").
 */
export const ARCHIVED_READ_ONLY_OPERATIONS: ReadonlySet<Operation> = new Set<Operation>([
  "feedback.create",
  "feedback.reattach",
  "feedback.status",
  "reply.create",
  "reviewToken.create",
]);

// ---------------------------------------------------------------------------------------------
// Readers (injectable; tests pass in-memory tables)

/** The Membership row fields the guard reads. */
export type MembershipRow = {
  role: DbRole;
  project: { id: string; archivedAt: Date | null };
};

/** Reads one Membership by `(projectId, userId)`. The default reads through Prisma. */
export type MembershipReader = (projectId: string, userId: string) => Promise<MembershipRow | null>;

/** The Prisma Membership reader on the client from `db`; database tests pass a test client. */
export function createPrismaMembershipReader(db: DbSource): MembershipReader {
  return async (projectId, userId) => {
    if (!UuidSchema.safeParse(projectId).success || !UuidSchema.safeParse(userId).success) {
      return null;
    }
    const prisma = await db();
    return prisma.membership.findUnique({
      where: { projectId_userId: { projectId, userId } },
      select: { role: true, project: { select: { id: true, archivedAt: true } } },
    });
  };
}

export const prismaMembershipReader: MembershipReader = createPrismaMembershipReader(appDb);

export type ResourceKind = "page" | "feedback" | "reply" | "invite" | "membership";

/** A Page, Feedback, Reply, Invite or Membership ID named by the request. */
export type ResourceRef = { kind: ResourceKind; id: string };

/** True when the resource exists and belongs to `projectId`. The default reads through Prisma. */
export type ResourceReader = (
  projectId: string,
  kind: ResourceKind,
  id: string,
) => Promise<boolean>;

/** The Prisma resource reader on the client from `db`; database tests pass a test client. */
export function createPrismaResourceReader(db: DbSource): ResourceReader {
  return async (projectId, kind, id) => {
    if (!UuidSchema.safeParse(projectId).success || !UuidSchema.safeParse(id).success) {
      return false;
    }
    const prisma = await db();
    const select = { id: true } as const;
    switch (kind) {
      case "page":
        return (await prisma.page.findFirst({ where: { id, projectId }, select })) !== null;
      case "feedback":
        return (
          (await prisma.feedback.findFirst({ where: { id, page: { projectId } }, select })) !== null
        );
      case "reply":
        return (
          (await prisma.reply.findFirst({
            where: { id, feedback: { page: { projectId } } },
            select,
          })) !== null
        );
      case "invite":
        return (await prisma.invite.findFirst({ where: { id, projectId }, select })) !== null;
      case "membership":
        return (await prisma.membership.findFirst({ where: { id, projectId }, select })) !== null;
    }
  };
}

export const prismaResourceReader: ResourceReader = createPrismaResourceReader(appDb);

// ---------------------------------------------------------------------------------------------
// Authentication

/**
 * Returns the token from an `Authorization: Bearer <token>` header, or null when the header is
 * missing or uses another scheme. The scheme name is case-insensitive (RFC 9110).
 */
export function bearerToken(authorization: string | null): string | null {
  if (authorization === null) return null;
  const match = /^Bearer +([^\s]+)\s*$/i.exec(authorization);
  return match ? (match[1] as string) : null;
}

/**
 * Authenticates a Review_Token for a route under `/api/projects/:projectId`. Throws 401 when the
 * header is missing or the token is malformed, badly signed, expired or for another Project
 * (Req 8.3, 8.4).
 */
export async function principalFromBearer(
  authorization: string | null,
  projectIdInPath: string,
  now: Date,
  options: ReviewTokenOptions = {},
): Promise<Principal> {
  const token = bearerToken(authorization);
  if (token === null) throw new Unauthorized();
  const verified = await verifyReviewToken(token, projectIdInPath, now, options);
  if (!verified.ok) throw new Unauthorized();
  return {
    userId: verified.value.userId,
    via: "review-token",
    tokenProjectId: verified.value.projectId,
  };
}

/** A Review_Token is valid only for its own Project (Req 8.3). */
function assertTokenProject(principal: Principal, projectId: string): void {
  // Normally caught at authentication; checked again so a caller cannot reuse a principal
  // across Projects.
  if (principal.via === "review-token" && principal.tokenProjectId !== projectId) {
    throw new Unauthorized();
  }
}

// ---------------------------------------------------------------------------------------------
// Guard entry points

export type AccessCheck = {
  minRole: Role;
  /** A resource the request names, checked against the path Project after Membership. */
  resource?: ResourceRef | null;
  /** Reject with 409 when the Project is archived. */
  write?: boolean;
};

export type GuardReaders = {
  readMembership: MembershipReader;
  readResource: ResourceReader;
};

const prismaReaders: GuardReaders = {
  readMembership: prismaMembershipReader,
  readResource: prismaResourceReader,
};

/**
 * Runs every guard check for an authenticated principal in the fixed order, reading Membership
 * at request time and the resource only for members. Throws the first failure.
 */
export async function authorize(
  principal: Principal,
  projectId: string,
  check: AccessCheck,
  readers: GuardReaders = prismaReaders,
): Promise<MemberContext> {
  assertTokenProject(principal, projectId);
  const membership = await readers.readMembership(projectId, principal.userId);
  const role = membership === null ? null : fromDbRole(membership.role);
  const resource = check.resource ?? null;
  const resourceInProject =
    role === null || resource === null
      ? true
      : await readers.readResource(projectId, resource.kind, resource.id);
  const archived = membership !== null && membership.project.archivedAt !== null;
  const decision = decideAccess({
    authenticated: true,
    role,
    resourceInProject,
    minRole: check.minRole,
    write: check.write === true,
    archived,
  });
  if (decision !== "allowed") throw accessError(decision);
  return { projectId, role: role as Role, archived };
}

/**
 * Checks the principal's current Membership of `projectId` (read at request time, Req 8.5).
 * A non-member and a missing Project both give the same 404 (Req 6.5); a Role below `minRole`
 * gives 403 (Req 6.6).
 */
export async function requireMember(
  principal: Principal,
  projectId: string,
  minRole: Role,
  readMembership: MembershipReader = prismaMembershipReader,
): Promise<MemberContext> {
  return authorize(principal, projectId, { minRole }, { readMembership, readResource: noResource });
}

const noResource: ResourceReader = async () => {
  throw new Error("requireMember: no resource is checked");
};

/**
 * Verifies that a Page, Feedback, Reply, Invite or Membership belongs to `projectId`; otherwise throws the
 * Not_Found_Response, the same for a missing resource and one in another Project (Req 6.7,
 * 6.8). Call only after the Membership check.
 */
export async function requireResource(
  projectId: string,
  kind: ResourceKind,
  id: string,
  readResource: ResourceReader = prismaResourceReader,
): Promise<void> {
  if (!(await readResource(projectId, kind, id))) throw new NotFound();
}
