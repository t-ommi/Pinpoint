// Unit tests for the Membership endpoints and services/memberships.ts (Req 23.1 to 23.8).
// Requests run through the real `defineRoute` pipeline with a Session principal; the
// Permission_Guard reads Memberships from the same in-memory store the service writes, so Role
// changes and removals apply to the next request.
import type { ErrorResponse, ListResponse } from "@pinpoint/shared";
import { describe, expect, it } from "vitest";
import { memoryMembershipRepo } from "../../../test/helpers/membership-repo";
import type { MemoryMembershipRepo } from "../../../test/helpers/membership-repo";
import type { RouteDeps } from "../http";
import { wouldLeaveNoOwner } from "../services/memberships";
import type { MembershipDTO } from "../services/memberships";
import { membershipRoutes } from "./memberships";

const appUrl = "https://app.example.test";
const ownerId = "11111111-1111-4111-8111-111111111111";
const memberId = "22222222-2222-4222-8222-222222222222";
const reviewerId = "33333333-3333-4333-8333-333333333333";
const strangerId = "44444444-4444-4444-8444-444444444444";
const projectId = "55555555-5555-4555-8555-555555555555";
const otherProjectId = "66666666-6666-4666-8666-666666666666";

const ownerMid = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const memberMid = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
const reviewerMid = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3";
const otherOwnerMid = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4";
const missingMid = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa9";

const NOT_FOUND = { error: { code: "not_found", message: "Not found" } };

function setup() {
  let sessionUser: string | null = ownerId;
  const repo: MemoryMembershipRepo = memoryMembershipRepo([projectId, otherProjectId], {
    [ownerId]: { name: "Olivia Owner", email: "owner@example.test" },
    [memberId]: { name: "Max Member", email: "member@example.test" },
    [reviewerId]: { name: "Rita Reviewer", email: "reviewer@example.test" },
    [strangerId]: { name: "Sam Stranger", email: "stranger@example.test" },
  });
  const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s));
  repo.memberships.push(
    { id: ownerMid, projectId, userId: ownerId, role: "OWNER", createdAt: at(1) },
    { id: memberMid, projectId, userId: memberId, role: "MEMBER", createdAt: at(2) },
    { id: reviewerMid, projectId, userId: reviewerId, role: "REVIEWER", createdAt: at(3) },
    {
      id: otherOwnerMid,
      projectId: otherProjectId,
      userId: strangerId,
      role: "OWNER",
      createdAt: at(4),
    },
  );
  const deps: Partial<RouteDeps> = {
    appUrl: () => appUrl,
    sessionUserId: async () => sessionUser,
    readMembership: async (pid, uid) => {
      const m = repo.memberships.find((x) => x.projectId === pid && x.userId === uid);
      return m === undefined ? null : { role: m.role, project: { id: pid, archivedAt: null } };
    },
    readResource: async (pid, kind, id) =>
      kind === "membership" && repo.memberships.some((m) => m.id === id && m.projectId === pid),
    logError: () => undefined,
  };
  return {
    repo,
    routes: membershipRoutes(repo, deps),
    signInAs: (id: string | null) => {
      sessionUser = id;
    },
  };
}

type Routes = ReturnType<typeof setup>["routes"];

const list = (routes: Routes, pid = projectId) =>
  routes.list(new Request(`${appUrl}/api/projects/${pid}/memberships`), {
    params: Promise.resolve({ projectId: pid }),
  });

const patch = (routes: Routes, membershipId: string, body: unknown, pid = projectId) =>
  routes.changeRole(
    new Request(`${appUrl}/api/projects/${pid}/memberships/${membershipId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ projectId: pid, membershipId }) },
  );

const remove = (routes: Routes, membershipId: string, pid = projectId) =>
  routes.remove(
    new Request(`${appUrl}/api/projects/${pid}/memberships/${membershipId}`, {
      method: "DELETE",
    }),
    { params: Promise.resolve({ projectId: pid, membershipId }) },
  );

const snapshot = (repo: MemoryMembershipRepo) => repo.memberships.map((m) => ({ ...m }));

describe("GET /projects/:projectId/memberships", () => {
  it("lists every Membership of the Project with name, email and Role (Req 23.1)", async () => {
    const { routes } = setup();
    const res = await list(routes);
    expect(res.status).toBe(200);
    const { items } = (await res.json()) as ListResponse<MembershipDTO>;
    expect(items.map((m) => [m.id, m.name, m.email, m.role])).toEqual([
      [ownerMid, "Olivia Owner", "owner@example.test", "Owner"],
      [memberMid, "Max Member", "member@example.test", "Member"],
      [reviewerMid, "Rita Reviewer", "reviewer@example.test", "Reviewer"],
    ]);
  });

  it("refuses a Member with 403 and a non-member with the Not_Found_Response", async () => {
    const { routes, signInAs } = setup();
    signInAs(memberId);
    expect((await list(routes)).status).toBe(403);
    signInAs(strangerId);
    const res = await list(routes);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual(NOT_FOUND);
    signInAs(null);
    expect((await list(routes)).status).toBe(401);
  });
});

describe("PATCH /projects/:projectId/memberships/:membershipId", () => {
  it("updates the Role, returns the Membership, and the guard uses it next (Req 23.2)", async () => {
    const { repo, routes, signInAs } = setup();
    const res = await patch(routes, memberMid, { role: "Owner" });
    expect(res.status).toBe(200);
    expect((await res.json()) as MembershipDTO).toEqual({
      id: memberMid,
      projectId,
      userId: memberId,
      name: "Max Member",
      email: "member@example.test",
      role: "Owner",
      createdAt: "2026-01-01T00:00:02.000Z",
    });
    expect(repo.locked).toEqual([projectId]);

    signInAs(memberId);
    expect((await list(routes)).status).toBe(200);
    // The promoted User can now demote the original Owner, since one Owner remains.
    expect((await patch(routes, ownerMid, { role: "Reviewer" })).status).toBe(200);
    signInAs(ownerId);
    expect((await list(routes)).status).toBe(403);
  });

  it("rejects demoting the last Owner with 409 and changes nothing (Req 23.4)", async () => {
    const { repo, routes } = setup();
    const before = snapshot(repo);
    const res = await patch(routes, ownerMid, { role: "Member" });
    expect(res.status).toBe(409);
    expect(((await res.json()) as ErrorResponse).error.code).toBe("last_owner");
    expect(repo.memberships).toEqual(before);
    // Setting the last Owner to Owner again leaves an Owner, so it is allowed.
    expect((await patch(routes, ownerMid, { role: "Owner" })).status).toBe(200);
  });

  it("allows demoting one of two Owners, then refuses the second", async () => {
    const { repo, routes } = setup();
    expect((await patch(routes, memberMid, { role: "Owner" })).status).toBe(200);
    expect((await patch(routes, ownerMid, { role: "Member" })).status).toBe(200);
    // The caller is no longer an Owner.
    expect((await patch(routes, memberMid, { role: "Member" })).status).toBe(403);
    expect(repo.memberships.filter((m) => m.projectId === projectId && m.role === "OWNER")).toEqual(
      [expect.objectContaining({ id: memberMid })],
    );
  });

  it.each([["Admin"], ["owner"], [""], [null]])(
    "rejects the Role %j with 400 naming the role field (Req 23.6)",
    async (role) => {
      const { repo, routes } = setup();
      const before = snapshot(repo);
      const res = await patch(routes, memberMid, { role });
      expect(res.status).toBe(400);
      expect(((await res.json()) as ErrorResponse).error.fields).toEqual(["role"]);
      expect(repo.memberships).toEqual(before);
    },
  );

  it("gives the Not_Found_Response for a missing or foreign Membership ID (Req 23.7)", async () => {
    const { repo, routes } = setup();
    const before = snapshot(repo);
    for (const mid of [missingMid, otherOwnerMid]) {
      const res = await patch(routes, mid, { role: "Member" });
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual(NOT_FOUND);
    }
    expect(repo.memberships).toEqual(before);
    expect(repo.locked).toEqual([]);
  });

  it("refuses a Member or Reviewer with 403, after the resource check (Req 23.8)", async () => {
    const { repo, routes, signInAs } = setup();
    const before = snapshot(repo);
    for (const user of [memberId, reviewerId]) {
      signInAs(user);
      expect((await patch(routes, ownerMid, { role: "Reviewer" })).status).toBe(403);
      expect((await patch(routes, otherOwnerMid, { role: "Reviewer" })).status).toBe(404);
    }
    expect(repo.memberships).toEqual(before);
  });
});

describe("DELETE /projects/:projectId/memberships/:membershipId", () => {
  it("deletes the Membership, keeps the User's Feedback and Replies, and the User then gets 404 (Req 23.3)", async () => {
    const { repo, routes, signInAs } = setup();
    const target = repo.memberships.find((m) => m.id === memberMid);
    if (target === undefined) throw new Error("setup");
    target.role = "OWNER";
    repo.feedback.push({ id: "f1", projectId, authorId: memberId });
    repo.replies.push({ id: "r1", projectId, authorId: memberId });

    const res = await remove(routes, memberMid);
    expect(res.status).toBe(204);
    expect(repo.memberships.some((m) => m.id === memberMid)).toBe(false);
    expect(repo.feedback).toEqual([{ id: "f1", projectId, authorId: memberId }]);
    expect(repo.replies).toEqual([{ id: "r1", projectId, authorId: memberId }]);

    signInAs(memberId);
    const after = await list(routes);
    expect(after.status).toBe(404);
    expect(await after.json()).toEqual(NOT_FOUND);
  });

  it("rejects removing the last Owner with 409 and changes nothing (Req 23.4)", async () => {
    const { repo, routes } = setup();
    const before = snapshot(repo);
    const res = await remove(routes, ownerMid);
    expect(res.status).toBe(409);
    expect(((await res.json()) as ErrorResponse).error.code).toBe("last_owner");
    expect(repo.memberships).toEqual(before);
  });

  it("gives the Not_Found_Response for a missing or foreign Membership ID (Req 23.7)", async () => {
    const { repo, routes } = setup();
    const before = snapshot(repo);
    for (const mid of [missingMid, otherOwnerMid]) {
      const res = await remove(routes, mid);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual(NOT_FOUND);
    }
    expect(repo.memberships).toEqual(before);
  });

  it("refuses a Member or Reviewer with 403 (Req 23.8)", async () => {
    const { repo, routes, signInAs } = setup();
    const before = snapshot(repo);
    for (const user of [memberId, reviewerId]) {
      signInAs(user);
      expect((await remove(routes, reviewerMid)).status).toBe(403);
    }
    expect(repo.memberships).toEqual(before);
  });
});

describe("wouldLeaveNoOwner", () => {
  const owners = [
    { id: "a", role: "Owner" as const },
    { id: "b", role: "Member" as const },
  ];

  it("is true only when the change removes the last Owner", () => {
    expect(wouldLeaveNoOwner(owners, { kind: "remove", membershipId: "a" })).toBe(true);
    expect(
      wouldLeaveNoOwner(owners, { kind: "changeRole", membershipId: "a", role: "Member" }),
    ).toBe(true);
    expect(
      wouldLeaveNoOwner(owners, { kind: "changeRole", membershipId: "a", role: "Owner" }),
    ).toBe(false);
    expect(wouldLeaveNoOwner(owners, { kind: "remove", membershipId: "b" })).toBe(false);
    const two = [...owners, { id: "c", role: "Owner" as const }];
    expect(wouldLeaveNoOwner(two, { kind: "remove", membershipId: "a" })).toBe(false);
  });
});
