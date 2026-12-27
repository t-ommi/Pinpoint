// Unit tests for guard.ts (Req 6.5, 6.6, 8.3, 8.4, 8.5). The Membership reader is an in-memory
// table so the check order can be tested without a database.
import { describe, expect, it } from "vitest";
import { Forbidden, NotFound, Unauthorized } from "./errors";
import {
  authorize,
  bearerToken,
  decideAccess,
  decideItemAccess,
  principalFromBearer,
  requireItem,
  requireMember,
  requireResource,
} from "./guard";
import type {
  AccessFacts,
  ItemFacts,
  ItemReader,
  MembershipReader,
  MembershipRow,
  Principal,
  ResourceReader,
} from "./guard";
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

describe("decideAccess", () => {
  const ok: AccessFacts = {
    authenticated: true,
    role: "Member",
    resourceInProject: true,
    minRole: "Member",
  };

  it("allows a member whose Role meets the minimum", () => {
    expect(decideAccess(ok)).toBe("allowed");
    expect(decideAccess({ ...ok, role: "Owner" })).toBe("allowed");
  });

  it("reports only the first failure in the order 401, 404, 403, 409", () => {
    const allBad: AccessFacts = {
      authenticated: false,
      role: null,
      resourceInProject: false,
      minRole: "Owner",
      write: true,
      archived: true,
    };
    expect(decideAccess(allBad)).toBe("unauthorized");
    expect(decideAccess({ ...allBad, authenticated: true })).toBe("not_found");
    expect(decideAccess({ ...allBad, authenticated: true, role: "Reviewer" })).toBe("not_found");
    expect(
      decideAccess({ ...allBad, authenticated: true, role: "Reviewer", resourceInProject: true }),
    ).toBe("forbidden");
    expect(
      decideAccess({ ...allBad, authenticated: true, role: "Owner", resourceInProject: true }),
    ).toBe("project_archived");
  });

  it("allows reads on an archived Project", () => {
    expect(decideAccess({ ...ok, archived: true, write: false })).toBe("allowed");
  });
});

describe("decideItemAccess", () => {
  const ok: ItemFacts = {
    authenticated: true,
    role: "Member",
    exists: true,
    deleted: false,
    isAuthor: true,
  };

  it("reports only the first failure in the order 401, 404, 403, 409", () => {
    const allBad: ItemFacts = {
      authenticated: false,
      role: null,
      exists: false,
      deleted: true,
      isAuthor: false,
      write: true,
      archived: true,
    };
    expect(decideItemAccess(allBad, "feedback.delete", false)).toBe("unauthorized");
    const authed = { ...allBad, authenticated: true };
    expect(decideItemAccess(authed, "feedback.delete", false)).toBe("not_found");
    expect(decideItemAccess({ ...authed, role: "Member" }, "feedback.delete", false)).toBe(
      "not_found",
    );
    const visible = { ...authed, role: "Member" as const, exists: true, deleted: false };
    expect(decideItemAccess(visible, "feedback.delete", false)).toBe("forbidden");
    expect(decideItemAccess({ ...visible, isAuthor: true }, "feedback.delete", false)).toBe(
      "project_archived",
    );
  });

  it("applies the Item_Author rules as the 403 check", () => {
    const owner = { ...ok, role: "Owner" as const, isAuthor: false };
    expect(decideItemAccess(owner, "feedback.edit", false)).toBe("forbidden");
    expect(decideItemAccess(owner, "feedback.delete", false)).toBe("allowed");
    expect(decideItemAccess(ok, "feedback.edit", false)).toBe("allowed");
    const reviewer = { ...ok, role: "Reviewer" as const, isAuthor: false };
    expect(decideItemAccess(reviewer, "feedback.priority", false)).toBe("forbidden");
    expect(decideItemAccess({ ...reviewer, isAuthor: true }, "feedback.priority", false)).toBe(
      "allowed",
    );
    expect(decideItemAccess({ ...ok, isAuthor: false }, "reply.history", false)).toBe("forbidden");
    expect(decideItemAccess(reviewer, "feedback.status", false)).toBe("forbidden");
    expect(decideItemAccess(reviewer, "feedback.view", false)).toBe("allowed");
  });

  it("gives 404 for a deleted item except Owner reads with ownerReadsDeleted", () => {
    const deleted = { ...ok, deleted: true };
    expect(decideItemAccess(deleted, "feedback.history", true)).toBe("not_found");
    expect(decideItemAccess({ ...deleted, role: "Owner" }, "feedback.view", true)).toBe("allowed");
    expect(decideItemAccess({ ...deleted, role: "Owner" }, "feedback.delete", false)).toBe(
      "not_found",
    );
    expect(decideItemAccess({ ...deleted, role: "Owner" }, "reply.create", false)).toBe(
      "not_found",
    );
  });
});

describe("requireItem", () => {
  const feedbackId = "44444444-4444-4444-8444-444444444444";
  const replyId = "55555555-5555-4555-8555-555555555555";
  const authorId = "66666666-6666-4666-8666-666666666666";
  const members = table({
    [`${projectId}:${userId}`]: { role: "OWNER", project: { id: projectId, archivedAt: null } },
    [`${projectId}:${authorId}`]: reviewer,
  });
  const author: Principal = { userId: authorId, via: "review-token", tokenProjectId: projectId };

  function items(feedbackDeleted: Date | null, replyDeleted: Date | null): ItemReader {
    return async (pid, kind, ids) => {
      if (pid !== projectId || ids.feedbackId !== feedbackId) return null;
      if (kind === "feedback") return { authorId, deletedAt: feedbackDeleted };
      if (ids.replyId !== replyId) return null;
      return { authorId, deletedAt: replyDeleted ?? feedbackDeleted };
    };
  }

  it("allows the author and returns the item facts", async () => {
    const readers = { readMembership: members, readItem: items(null, null) };
    await expect(
      requireItem(author, projectId, "reply", { feedbackId, replyId }, "reply.edit", {}, readers),
    ).resolves.toEqual({
      projectId,
      role: "Reviewer",
      archived: false,
      isAuthor: true,
      deleted: false,
    });
    await expect(
      requireItem(
        principal,
        projectId,
        "reply",
        { feedbackId, replyId },
        "reply.edit",
        {},
        readers,
      ),
    ).rejects.toBeInstanceOf(Forbidden);
  });

  it("does not read the item for a non-member", async () => {
    let reads = 0;
    const readItem: ItemReader = async (...args) => {
      reads += 1;
      return items(null, null)(...args);
    };
    const outsider: Principal = { userId: "x", via: "review-token", tokenProjectId: projectId };
    await expect(
      requireItem(
        outsider,
        projectId,
        "feedback",
        { feedbackId },
        "feedback.view",
        {},
        {
          readMembership: members,
          readItem,
        },
      ),
    ).rejects.toBeInstanceOf(NotFound);
    expect(reads).toBe(0);
  });

  it("treats a Reply under a deleted Feedback as deleted", async () => {
    const readers = { readMembership: members, readItem: items(now, null) };
    await expect(
      requireItem(author, projectId, "reply", { feedbackId, replyId }, "reply.delete", {}, readers),
    ).rejects.toBeInstanceOf(NotFound);
    await expect(
      requireItem(
        principal,
        projectId,
        "reply",
        { feedbackId, replyId },
        "reply.history",
        { ownerReadsDeleted: true },
        readers,
      ),
    ).resolves.toMatchObject({ role: "Owner", deleted: true });
  });

  it("gives 409 for a write on an archived Project", async () => {
    const archived = table({
      [`${projectId}:${authorId}`]: { role: "MEMBER", project: { id: projectId, archivedAt: now } },
    });
    await expect(
      requireItem(
        author,
        projectId,
        "feedback",
        { feedbackId },
        "feedback.edit",
        { write: true },
        { readMembership: archived, readItem: items(null, null) },
      ),
    ).rejects.toMatchObject({ status: 409 });
  });
});

describe("authorize and requireResource", () => {
  const feedbackId = "44444444-4444-4444-8444-444444444444";
  const resources: ResourceReader = async (pid, kind, id) =>
    pid === projectId && kind === "feedback" && id === feedbackId;

  it("reads the resource only for members and gives 404 for another Project's resource", async () => {
    let resourceReads = 0;
    const counting: ResourceReader = async (...args) => {
      resourceReads += 1;
      return resources(...args);
    };
    const readers = { readMembership: table({}), readResource: counting };
    const check = {
      minRole: "Reviewer" as const,
      resource: { kind: "feedback" as const, id: feedbackId },
    };
    await expect(authorize(principal, projectId, check, readers)).rejects.toBeInstanceOf(NotFound);
    expect(resourceReads).toBe(0);

    const member = { ...readers, readMembership: table({ [`${projectId}:${userId}`]: reviewer }) };
    await expect(authorize(principal, projectId, check, member)).resolves.toMatchObject({
      role: "Reviewer",
    });
    const missing = { ...check, resource: { kind: "feedback" as const, id: userId } };
    await expect(authorize(principal, projectId, missing, member)).rejects.toBeInstanceOf(NotFound);
  });

  it("gives 404 for a foreign resource before 403 for a low Role", async () => {
    const readers = {
      readMembership: table({ [`${projectId}:${userId}`]: reviewer }),
      readResource: resources,
    };
    const check = {
      minRole: "Owner" as const,
      resource: { kind: "feedback" as const, id: userId },
    };
    await expect(authorize(principal, projectId, check, readers)).rejects.toBeInstanceOf(NotFound);
  });

  it("gives 409 for a write on an archived Project and allows reads", async () => {
    const readers = {
      readMembership: table({
        [`${projectId}:${userId}`]: { role: "MEMBER", project: { id: projectId, archivedAt: now } },
      }),
      readResource: resources,
    };
    await expect(
      authorize(principal, projectId, { minRole: "Reviewer", write: true }, readers),
    ).rejects.toMatchObject({ status: 409, code: "project_archived" });
    await expect(
      authorize(principal, projectId, { minRole: "Reviewer" }, readers),
    ).resolves.toEqual({ projectId, role: "Member", archived: true });
  });

  it("requireResource throws the Not_Found_Response for a miss", async () => {
    await expect(
      requireResource(projectId, "feedback", feedbackId, resources),
    ).resolves.toBeUndefined();
    await expect(
      requireResource(otherProject, "feedback", feedbackId, resources),
    ).rejects.toBeInstanceOf(NotFound);
  });
});
