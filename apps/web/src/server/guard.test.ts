// Unit tests for guard.ts (Req 6.5, 6.6, 8.3, 8.4, 8.5). The Membership reader is an in-memory
// table so the check order can be tested without a database.
import { describe, expect, it } from "vitest";
import { Forbidden, NotFound, Unauthorized } from "./errors";
import { bearerToken, principalFromBearer, requireMember } from "./guard";
import type { MembershipReader, MembershipRow, Principal } from "./guard";
import { issueReviewToken } from "./review-token";

const secret = "guard-test-secret";
const userId = "11111111-1111-4111-8111-111111111111";
const projectId = "22222222-2222-4222-8222-222222222222";
const otherProject = "33333333-3333-4333-8333-333333333333";
const now = new Date("2026-01-01T00:00:00Z");

function table(rows: Record<string, MembershipRow>): MembershipReader {
  return async (pid, uid) => rows[`${pid}:${uid}`] ?? null;
}

const reviewer: MembershipRow = { role: "REVIEWER", project: { id: projectId, archivedAt: null } };
const principal: Principal = { userId, via: "review-token", tokenProjectId: projectId };

describe("bearerToken", () => {
  it("extracts a Bearer token and ignores other schemes", () => {
    expect(bearerToken("Bearer abc.def.ghi")).toBe("abc.def.ghi");
    expect(bearerToken("bearer  abc")).toBe("abc");
    expect(bearerToken(null)).toBeNull();
    expect(bearerToken("Basic abc")).toBeNull();
    expect(bearerToken("Bearer ")).toBeNull();
    expect(bearerToken("Bearer a b")).toBeNull();
  });
});

describe("principalFromBearer", () => {
  it("returns a review-token principal for a valid token", async () => {
    const { token } = await issueReviewToken(userId, projectId, now, { secret });
    await expect(
      principalFromBearer(`Bearer ${token}`, projectId, now, { secret }),
    ).resolves.toEqual(principal);
  });

  it("throws 401 for a missing header, another Project or an expired token", async () => {
    const { token } = await issueReviewToken(userId, projectId, now, { secret });
    const later = new Date(now.getTime() + 3600_000);
    await expect(principalFromBearer(null, projectId, now, { secret })).rejects.toBeInstanceOf(
      Unauthorized,
    );
    await expect(
      principalFromBearer(`Bearer ${token}`, otherProject, now, { secret }),
    ).rejects.toBeInstanceOf(Unauthorized);
    await expect(
      principalFromBearer(`Bearer ${token}`, projectId, later, { secret }),
    ).rejects.toBeInstanceOf(Unauthorized);
  });
});

describe("requireMember", () => {
  const read = table({ [`${projectId}:${userId}`]: reviewer });

  it("returns the current Role for a member", async () => {
    await expect(requireMember(principal, projectId, "Reviewer", read)).resolves.toEqual({
      projectId,
      role: "Reviewer",
      archived: false,
    });
  });

  it("gives 404 for a non-member or missing Project", async () => {
    const outsider: Principal = { userId: "x", via: "review-token", tokenProjectId: projectId };
    await expect(requireMember(outsider, projectId, "Reviewer", read)).rejects.toBeInstanceOf(
      NotFound,
    );
  });

  it("gives 403 when the Role is below the minimum", async () => {
    await expect(requireMember(principal, projectId, "Member", read)).rejects.toBeInstanceOf(
      Forbidden,
    );
  });

  it("gives 401 for a token principal used on another Project, before any read", async () => {
    let reads = 0;
    const counting: MembershipReader = async (...args) => {
      reads += 1;
      return read(...args);
    };
    await expect(
      requireMember(principal, otherProject, "Reviewer", counting),
    ).rejects.toBeInstanceOf(Unauthorized);
    expect(reads).toBe(0);
  });

  it("reports an archived Project", async () => {
    const archived = table({
      [`${projectId}:${userId}`]: { role: "OWNER", project: { id: projectId, archivedAt: now } },
    });
    await expect(requireMember(principal, projectId, "Owner", archived)).resolves.toEqual({
      projectId,
      role: "Owner",
      archived: true,
    });
  });
});
