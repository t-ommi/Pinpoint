// Unit tests for the Invite endpoints and services/invites.ts (Req 3.10, 22.1, 22.3, 22.5 to
// 22.11). Requests run through the real `defineRoute` pipeline with a Session principal;
// Memberships and Invites come from one in-memory store, so an accepted Invite is visible to
// the Permission_Guard on the next request.
import { createHash } from "node:crypto";
import type { ErrorResponse, ListResponse } from "@pinpoint/shared";
import { describe, expect, it } from "vitest";
import { memoryInviteRepo } from "../../../test/helpers/invite-repo";
import type { MemoryInviteRepo } from "../../../test/helpers/invite-repo";
import type { RouteDeps } from "../http";
import { unlimitedRateLimiter } from "../../../test/helpers/rate-limiter";
import {
  INVITE_TTL_MS,
  classifyInvite,
  decideInviteAccept,
  generateInviteToken,
  hashInviteToken,
  inviteLinkFor,
} from "../services/invites";
import type { CreatedInviteDTO, InviteDTO, InvitePreviewDTO } from "../services/invites";
import { inviteRoutes } from "./invites";

const appUrl = "https://app.example.test";
const ownerId = "11111111-1111-4111-8111-111111111111";
const inviteeId = "22222222-2222-4222-8222-222222222222";
const strangerId = "33333333-3333-4333-8333-333333333333";
const projectId = "44444444-4444-4444-8444-444444444444";
const otherProjectId = "55555555-5555-4555-8555-555555555555";
const now = new Date("2026-01-01T00:00:00Z");

const INVALID_BODY = {
  error: { code: "invite_invalid", message: "This invite link is invalid or has expired." },
};

function setup(options: { userId?: string | null } = {}) {
  let sessionUser: string | null = options.userId === undefined ? ownerId : options.userId;
  let clock = now;
  const repo: MemoryInviteRepo = memoryInviteRepo(
    { [projectId]: "Marketing site", [otherProjectId]: "Other" },
    {
      [ownerId]: "owner@example.test",
      [inviteeId]: "invitee@example.test",
      [strangerId]: "stranger@example.test",
    },
    undefined,
    () => clock,
  );
  repo.memberships.push({ projectId, userId: ownerId, role: "OWNER" });
  repo.memberships.push({ projectId: otherProjectId, userId: ownerId, role: "OWNER" });
  const deps: Partial<RouteDeps> = {
    rateLimit: unlimitedRateLimiter,
    now: () => clock,
    appUrl: () => appUrl,
    sessionUserId: async () => sessionUser,
    readMembership: async (pid, uid) => {
      const m = repo.memberships.find((x) => x.projectId === pid && x.userId === uid);
      return m === undefined ? null : { role: m.role, project: { id: pid, archivedAt: null } };
    },
    readResource: async (pid, kind, id) =>
      kind === "invite" && repo.invites.some((i) => i.id === id && i.projectId === pid),
    logError: () => undefined,
  };
  return {
    repo,
    routes: inviteRoutes(repo, deps),
    signInAs: (id: string | null) => {
      sessionUser = id;
    },
    setNow: (d: Date) => {
      clock = d;
    },
  };
}

type Routes = ReturnType<typeof setup>["routes"];

const projectCtx = (pid = projectId) => ({ params: Promise.resolve({ projectId: pid }) });
const tokenCtx = (token: string) => ({ params: Promise.resolve({ token }) });

function createInvite(routes: Routes, body: unknown, pid = projectId) {
  return routes.create(
    new Request(`${appUrl}/api/projects/${pid}/invites`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    projectCtx(pid),
  );
}

async function createOk(routes: Routes, email = "Invitee@Example.test", role = "Member") {
  const res = await createInvite(routes, { email, role });
  expect(res.status).toBe(201);
  const dto = (await res.json()) as CreatedInviteDTO;
  return { dto, token: dto.inviteLink.slice(`${appUrl}/invite/`.length) };
}

const show = (routes: Routes, token: string) =>
  routes.show(new Request(`${appUrl}/api/invites/${token}`), tokenCtx(token));
const accept = (routes: Routes, token: string) =>
  routes.accept(
    new Request(`${appUrl}/api/invites/${token}/accept`, { method: "POST" }),
    tokenCtx(token),
  );

describe("POST /projects/:projectId/invites", () => {
  it("stores the normalized email, only the token hash and a 7-day expiry (Req 3.10, 22.1)", async () => {
    const { repo, routes } = setup();
    const res = await createInvite(routes, { email: "  Invitee@Example.TEST ", role: "Reviewer" });

    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const dto = (await res.json()) as CreatedInviteDTO;
    expect(dto.inviteLink.startsWith(`${appUrl}/invite/`)).toBe(true);
    const token = dto.inviteLink.slice(`${appUrl}/invite/`.length);
    expect(Buffer.from(token, "base64url")).toHaveLength(32);

    expect(repo.created).toHaveLength(1);
    const stored = repo.invites[0];
    expect(stored?.tokenHash).toBe(createHash("sha256").update(token).digest("hex"));
    expect(stored?.invitedEmail).toBe("invitee@example.test");
    expect(stored?.role).toBe("REVIEWER");
    expect(stored?.expiresAt.getTime()).toBe(now.getTime() + INVITE_TTL_MS);
    expect(JSON.stringify(repo.invites)).not.toContain(token);

    expect(dto).toEqual({
      id: stored?.id,
      projectId,
      email: "invitee@example.test",
      role: "Reviewer",
      expiresAt: new Date(now.getTime() + 7 * 86_400_000).toISOString(),
      createdAt: now.toISOString(),
      inviteLink: dto.inviteLink,
    });
  });

  it("gives every Invite a different token", async () => {
    const { repo, routes } = setup();
    const a = await createOk(routes);
    const b = await createOk(routes);
    expect(a.token).not.toBe(b.token);
    expect(new Set(repo.invites.map((i) => i.tokenHash)).size).toBe(2);
  });

  it.each([
    ["the Owner Role", { email: "a@example.test", role: "Owner" }, ["role"]],
    ["an unknown Role", { email: "a@example.test", role: "Admin" }, ["role"]],
    ["a missing email", { role: "Member" }, ["email"]],
    ["a malformed email", { email: "not-an-email", role: "Member" }, ["email"]],
    [
      "an email over 254 characters",
      { email: `${"a".repeat(250)}@x.io`, role: "Member" },
      ["email"],
    ],
  ])("rejects %s with 400 and creates no Invite (Req 22.10)", async (_name, body, fields) => {
    const { repo, routes } = setup();
    const res = await createInvite(routes, body);
    expect(res.status).toBe(400);
    expect(((await res.json()) as ErrorResponse).error.fields).toEqual(fields);
    expect(repo.created).toHaveLength(0);
  });

  it("refuses a Member with 403 and a non-member with the Not_Found_Response", async () => {
    const { repo, routes, signInAs } = setup();
    repo.memberships.push({ projectId, userId: inviteeId, role: "MEMBER" });
    signInAs(inviteeId);
    expect((await createInvite(routes, { email: "x@example.test", role: "Member" })).status).toBe(
      403,
    );
    signInAs(strangerId);
    const res = await createInvite(routes, { email: "x@example.test", role: "Member" });
    expect(res.status).toBe(404);
    expect(repo.created).toHaveLength(0);
  });

  it("needs a Session", async () => {
    const { repo, routes } = setup({ userId: null });
    expect((await createInvite(routes, { email: "x@example.test", role: "Member" })).status).toBe(
      401,
    );
    expect(repo.created).toHaveLength(0);
  });
});

describe("GET /projects/:projectId/invites", () => {
  it("lists only pending, unexpired Invites without tokens or hashes (Req 22.9)", async () => {
    const { repo, routes, setNow } = setup();
    const pending = await createOk(routes, "pending@example.test");
    await createOk(routes, "accepted@example.test");
    await createOk(routes, "expired@example.test");
    const [, acceptedRow, expiredRow] = repo.invites;
    if (acceptedRow === undefined || expiredRow === undefined) throw new Error("setup");
    acceptedRow.acceptedAt = now;
    expiredRow.expiresAt = new Date(now.getTime() + 1000);
    setNow(new Date(now.getTime() + 1000));

    const res = await routes.list(
      new Request(`${appUrl}/api/projects/${projectId}/invites`),
      projectCtx(),
    );
    expect(res.status).toBe(200);
    const { items } = (await res.json()) as ListResponse<InviteDTO>;
    expect(items.map((i) => i.email)).toEqual(["pending@example.test"]);
    expect(Object.keys(items[0] ?? {}).sort()).toEqual([
      "createdAt",
      "email",
      "expiresAt",
      "id",
      "projectId",
      "role",
    ]);
    expect(JSON.stringify(items)).not.toContain(pending.token);
  });
});

describe("DELETE /projects/:projectId/invites/:inviteId", () => {
  const revoke = (routes: Routes, inviteId: string, pid = projectId) =>
    routes.revoke(
      new Request(`${appUrl}/api/projects/${pid}/invites/${inviteId}`, { method: "DELETE" }),
      { params: Promise.resolve({ projectId: pid, inviteId }) },
    );

  it("deletes the Invite, so its link gives the invalid-invite error (Req 22.8)", async () => {
    const { repo, routes, signInAs } = setup();
    const { dto, token } = await createOk(routes);

    const res = await revoke(routes, dto.id);
    expect(res.status).toBe(204);
    expect(repo.invites).toHaveLength(0);

    signInAs(inviteeId);
    const shown = await show(routes, token);
    expect(shown.status).toBe(410);
    expect(await shown.json()).toEqual(INVALID_BODY);
    const accepted = await accept(routes, token);
    expect(accepted.status).toBe(410);
    expect(repo.memberships.some((m) => m.userId === inviteeId)).toBe(false);
  });

  it("gives the Not_Found_Response for an Invite of another Project", async () => {
    const { repo, routes } = setup();
    const { dto } = await createOk(routes);
    const res = await revoke(routes, dto.id, otherProjectId);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: { code: "not_found", message: "Not found" } });
    expect(repo.invites).toHaveLength(1);
  });
});

describe("GET /invites/:token", () => {
  it("shows the Project name and Role of a valid Invite and creates nothing (Req 22.11)", async () => {
    const { repo, routes, signInAs } = setup();
    const { token } = await createOk(routes, "invitee@example.test", "Reviewer");
    signInAs(inviteeId);
    const res = await show(routes, token);
    expect(res.status).toBe(200);
    expect((await res.json()) as InvitePreviewDTO).toEqual({
      projectId,
      projectName: "Marketing site",
      role: "Reviewer",
    });
    expect(repo.memberships.some((m) => m.userId === inviteeId)).toBe(false);
    expect(repo.invites[0]?.acceptedAt).toBeNull();
  });

  it("gives one identical 410 body for unknown, malformed, expired and accepted Invites (Req 22.6)", async () => {
    const { repo, routes, setNow } = setup();
    const expired = await createOk(routes, "a@example.test");
    const acceptedInvite = await createOk(routes, "b@example.test");
    const [expiredRow, acceptedRow] = repo.invites;
    if (expiredRow === undefined || acceptedRow === undefined) throw new Error("setup");
    expiredRow.expiresAt = new Date(now.getTime() + 500);
    acceptedRow.acceptedAt = now;
    setNow(new Date(now.getTime() + 500));

    for (const token of [generateInviteToken(), "short", expired.token, acceptedInvite.token]) {
      const res = await show(routes, token);
      expect(res.status).toBe(410);
      expect(await res.json()).toEqual(INVALID_BODY);
    }
  });

  it("needs a Session", async () => {
    const { routes, signInAs } = setup();
    const { token } = await createOk(routes);
    signInAs(null);
    expect((await show(routes, token)).status).toBe(401);
  });
});

describe("POST /invites/:token/accept", () => {
  it("creates the Membership with the Invite Role and sets acceptedAt (Req 22.3)", async () => {
    const { repo, routes, signInAs, setNow } = setup();
    const { token } = await createOk(routes, "INVITEE@example.test", "Reviewer");
    signInAs(inviteeId);
    const later = new Date(now.getTime() + 60_000);
    setNow(later);

    const res = await accept(routes, token);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ projectId, role: "Reviewer" });
    expect(repo.memberships).toContainEqual({ projectId, userId: inviteeId, role: "REVIEWER" });
    expect(repo.invites[0]?.acceptedAt).toEqual(later);
    expect(repo.locked).toEqual([hashInviteToken(token)]);

    // A second accept of the same link is invalid and adds nothing.
    const again = await accept(routes, token);
    expect(again.status).toBe(410);
    expect(await again.json()).toEqual(INVALID_BODY);
    expect(repo.memberships.filter((m) => m.userId === inviteeId)).toHaveLength(1);
  });

  it("returns 403 for a different email and leaves everything unchanged (Req 22.5)", async () => {
    const { repo, routes, signInAs } = setup();
    const { token } = await createOk(routes);
    signInAs(strangerId);
    const res = await accept(routes, token);
    expect(res.status).toBe(403);
    expect(((await res.json()) as ErrorResponse).error.code).toBe("forbidden");
    expect(repo.memberships.some((m) => m.userId === strangerId)).toBe(false);
    expect(repo.invites[0]?.acceptedAt).toBeNull();
  });

  it("checks validity before the email: an expired Invite gives 410 to anyone (Req 22.6)", async () => {
    const { routes, signInAs, setNow } = setup();
    const { token } = await createOk(routes);
    setNow(new Date(now.getTime() + INVITE_TTL_MS));
    signInAs(strangerId);
    const res = await accept(routes, token);
    expect(res.status).toBe(410);
    expect(await res.json()).toEqual(INVALID_BODY);
  });

  it("keeps the existing Role of a current member and creates no second Membership (Req 22.7)", async () => {
    const { repo, routes, signInAs } = setup();
    repo.memberships.push({ projectId, userId: inviteeId, role: "MEMBER" });
    const { token } = await createOk(routes, "invitee@example.test", "Reviewer");
    signInAs(inviteeId);

    const res = await accept(routes, token);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ projectId, role: "Member" });
    expect(repo.memberships.filter((m) => m.userId === inviteeId)).toEqual([
      { projectId, userId: inviteeId, role: "MEMBER" },
    ]);
    expect(repo.invites[0]?.acceptedAt).toEqual(now);
  });

  it("lets the new member pass the Permission_Guard afterwards", async () => {
    const { routes, signInAs } = setup();
    const { token } = await createOk(routes, "invitee@example.test", "Member");
    signInAs(inviteeId);
    // Before accepting, the Project looks missing; Owner-only list is 403 once a Member.
    const list = () =>
      routes.list(new Request(`${appUrl}/api/projects/${projectId}/invites`), projectCtx());
    expect((await list()).status).toBe(404);
    expect((await accept(routes, token)).status).toBe(200);
    expect((await list()).status).toBe(403);
  });

  it("needs a Session and creates nothing without one (Req 22.4)", async () => {
    const { repo, routes, signInAs } = setup();
    const { token } = await createOk(routes);
    signInAs(null);
    expect((await accept(routes, token)).status).toBe(401);
    expect(repo.memberships).toHaveLength(2);
    expect(repo.invites[0]?.acceptedAt).toBeNull();
  });
});

describe("pure Invite helpers", () => {
  const valid = { acceptedAt: null, expiresAt: new Date(now.getTime() + 1), invitedEmail: "a@b.c" };

  it("classifyInvite treats missing, accepted and expired (expiry <= now) as invalid", () => {
    expect(classifyInvite(null, now)).toBe("invalid");
    expect(classifyInvite({ ...valid, acceptedAt: now }, now)).toBe("invalid");
    expect(classifyInvite({ ...valid, expiresAt: now }, now)).toBe("invalid");
    expect(classifyInvite(valid, now)).toBe("valid");
  });

  it("decideInviteAccept compares normalized emails only for valid Invites", () => {
    expect(decideInviteAccept(valid, "  A@B.C ", now)).toBe("accept");
    expect(decideInviteAccept(valid, "x@b.c", now)).toBe("email_mismatch");
    expect(decideInviteAccept(null, "a@b.c", now)).toBe("invalid");
    expect(decideInviteAccept({ ...valid, acceptedAt: now }, "x@b.c", now)).toBe("invalid");
  });

  it("inviteLinkFor builds the link on APP_URL without a doubled slash", () => {
    expect(inviteLinkFor("https://app.example.test/", "tok")).toBe(
      "https://app.example.test/invite/tok",
    );
  });

  it("hashInviteToken is the SHA-256 hex of the token", () => {
    expect(hashInviteToken("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
});
