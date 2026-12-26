// Permission_Guard, minimal version for Bearer principals (Req 6.5, 8.3, 8.4, 8.5).
//
// Task 10.5 adds Session principals, `requireResource` and the archived-Project check. The
// order of checks is fixed: a missing or invalid credential is 401 before any Project read,
// then a missing Membership (or Project) is 404, then a low Role is 403 (Req 6.13).
import { roleMeets } from "@pinpoint/shared";
import type { Role } from "@pinpoint/shared";
import { fromDbRole } from "./enum-map";
import type { DbRole } from "./enum-map";
import { Forbidden, NotFound, Unauthorized } from "./errors";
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

/** The Membership row fields the guard reads. */
export type MembershipRow = {
  role: DbRole;
  project: { id: string; archivedAt: Date | null };
};

/** Reads one Membership by `(projectId, userId)`. The default reads through Prisma. */
export type MembershipReader = (projectId: string, userId: string) => Promise<MembershipRow | null>;

export const prismaMembershipReader: MembershipReader = async (projectId, userId) => {
  // Imported lazily so modules that only use the pure parts do not open a database pool.
  const { prisma } = await import("./db");
  return prisma.membership.findUnique({
    where: { projectId_userId: { projectId, userId } },
    select: { role: true, project: { select: { id: true, archivedAt: true } } },
  });
};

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
  // A Review_Token is valid only for its own Project (Req 8.3). Normally caught at
  // authentication; checked again so a caller cannot reuse a principal across Projects.
  if (principal.via === "review-token" && principal.tokenProjectId !== projectId) {
    throw new Unauthorized();
  }
  const membership = await readMembership(projectId, principal.userId);
  if (!membership) throw new NotFound();
  const role = fromDbRole(membership.role);
  if (!roleMeets(role, minRole)) throw new Forbidden();
  return { projectId, role, archived: membership.project.archivedAt !== null };
}
