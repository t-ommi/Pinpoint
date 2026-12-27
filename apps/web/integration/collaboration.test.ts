// Database integration tests for collaboration (Req 6.7, 6.8, 17.4, 19.4, 20.1 to 20.4, 21.1,
// 21.5, 22.3, 22.6 to 22.8, 23.4, 23.7). Requests run through the real route handlers and
// Permission_Guard with the Prisma implementations bound to TEST_DATABASE_URL; the concurrency
// tests also call the services directly so two transactions are forced to overlap. Runs only
// through `pnpm test:db`.
import { randomUUID } from "node:crypto";
import { STATUSES } from "@pinpoint/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type { AuthStore, AuthUser } from "@/server/auth-core";
import { fixedDb } from "@/server/db-source";
import type { DbStatus } from "@/server/enum-map";
import { InviteInvalid, LastOwner } from "@/server/errors";
import type { RouteDeps } from "@/server/http";
import { feedbackCollectionRoutes, feedbackItemRoutes } from "@/server/routes/feedback";
import { inviteRoutes } from "@/server/routes/invites";
import { membershipRoutes } from "@/server/routes/memberships";
import { projectCollectionRoutes } from "@/server/routes/projects";
import { replyRoutes } from "@/server/routes/replies";
import { compareFeedbackDesc, createPrismaFeedbackRepo } from "@/server/services/feedback";
import type { FeedbackRepo } from "@/server/services/feedback";
import {
  acceptInvite,
  createPrismaInviteRepo,
  prismaInviteAcceptTx,
} from "@/server/services/invites";
import type { InviteRepo } from "@/server/services/invites";
import {
  changeMembershipRole,
  createPrismaMembershipRepo,
  prismaMembershipChangeTx,
  removeMembership,
} from "@/server/services/memberships";
import type { MembershipRepo } from "@/server/services/memberships";
import { createPrismaProjectRepo } from "@/server/services/projects";
import { createPrismaReplyRepo, orderThread } from "@/server/services/replies";
import type { ReplyRepo } from "@/server/services/replies";
import {
  ANCHOR,
  SITE,
  call,
  createUser,
  feedbackBody,
  openTestDatabase,
  routeDeps,
  signIn,
  truncateAll,
} from "./support";
import type { Claims } from "./support";

const CURSOR_SECRET = "integration-cursor-secret-0123456789abcdef";
const NOT_FOUND = { error: { code: "not_found", message: "Not found" } };
const INVITE_INVALID = {
  error: { code: "invite_invalid", message: "This invite link is invalid or has expired." },
};

let prisma: PrismaClient;
let store: AuthStore;
let deps: RouteDeps;
let feedbackRepo: FeedbackRepo;
let replyRepo: ReplyRepo;
let inviteRepo: InviteRepo;
let membershipRepo: MembershipRepo;

beforeAll(() => {
  ({ prisma, store } = openTestDatabase());
  deps = routeDeps(prisma, store);
  const db = fixedDb(prisma);
  feedbackRepo = createPrismaFeedbackRepo(db);
  replyRepo = createPrismaReplyRepo(db);
  inviteRepo = createPrismaInviteRepo(db);
  membershipRepo = createPrismaMembershipRepo(db);
});

afterAll(async () => {
  await prisma.$disconnect();
});

// ---------------------------------------------------------------------------------------------
// Helpers

const feedbackList = () =>
  feedbackCollectionRoutes(feedbackRepo, deps, { cursorSecret: () => CURSOR_SECRET });
const feedbackItem = (repo: FeedbackRepo = feedbackRepo) => feedbackItemRoutes(repo, deps);
const replies = () => replyRoutes(replyRepo, deps);
const invites = () => inviteRoutes(inviteRepo, deps);
const memberships = () => membershipRoutes(membershipRepo, deps);

async function createProject(claims: Claims, name: string): Promise<string> {
  const res = await call(
    projectCollectionRoutes(createPrismaProjectRepo(fixedDb(prisma)), deps).POST,
    "/api/projects",
    { claims, body: { name, baseUrl: `${SITE}/` } },
  );
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

async function createFeedback(
  claims: Claims,
  projectId: string,
  title = "Clipped label",
): Promise<{ id: string; pageId: string }> {
  const res = await call(feedbackList().POST, `/api/projects/${projectId}/feedback`, {
    claims,
    body: feedbackBody(title),
    params: { projectId },
  });
  expect(res.status).toBe(201);
  return (await res.json()) as { id: string; pageId: string };
}

async function membershipId(projectId: string, userId: string): Promise<string> {
  const row = await prisma.membership.findUniqueOrThrow({
    where: { projectId_userId: { projectId, userId } },
    select: { id: true },
  });
  return row.id;
}

async function ownerCount(projectId: string): Promise<number> {
  return prisma.membership.count({ where: { projectId, role: "OWNER" } });
}

async function createInviteToken(
  owner: Claims,
  projectId: string,
  email: string,
  role: "Member" | "Reviewer",
): Promise<{ id: string; token: string }> {
  const res = await call(invites().create, `/api/projects/${projectId}/invites`, {
    claims: owner,
    body: { email, role },
    params: { projectId },
  });
  expect(res.status).toBe(201);
  const created = (await res.json()) as { id: string; inviteLink: string };
  const segment = new URL(created.inviteLink).pathname.split("/").pop() ?? "";
  return { id: created.id, token: decodeURIComponent(segment) };
}

function acceptCall(claims: Claims, token: string): Promise<Response> {
  return call(invites().accept, `/api/invites/${token}/accept`, {
    method: "POST",
    claims,
    params: { token },
  });
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Holds the first transaction right after it takes its row lock until `release()`. */
function lockGate() {
  let markLocked!: () => void;
  let release!: () => void;
  const locked = new Promise<void>((resolve) => (markLocked = resolve));
  const released = new Promise<void>((resolve) => (release = resolve));
  return { locked, released, markLocked: () => markLocked(), release: () => release() };
}

type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };

/** Runs `p` and records when it settles; the returned promise never rejects. */
function track<T>(p: Promise<T>): { settled: () => boolean; result: Promise<Settled<T>> } {
  let done = false;
  const result = p.then(
    (value): Settled<T> => {
      done = true;
      return { ok: true, value };
    },
    (error: unknown): Settled<T> => {
      done = true;
      return { ok: false, error };
    },
  );
  return { settled: () => done, result };
}

// ---------------------------------------------------------------------------------------------

describe("cross-project IDs (Req 6.7, 6.8, 21.5, 23.7)", () => {
  it("gives the Not_Found_Response for IDs of another Project and changes nothing", async () => {
    await truncateAll(prisma);
    const ownerUser = await createUser(prisma, "Olive Owner");
    const owner = await signIn(ownerUser, store);
    const a = await createProject(owner, "Site A");
    const b = await createProject(owner, "Site B");
    await createFeedback(owner, a, "Feedback in A");
    const fbB = await createFeedback(owner, b, "Feedback in B");
    const replyRes = await call(replies().POST, `/api/projects/${b}/feedback/${fbB.id}/replies`, {
      claims: owner,
      body: { body: "Reply in B" },
      params: { projectId: b, feedbackId: fbB.id },
    });
    expect(replyRes.status).toBe(201);
    const max = await createUser(prisma, "Max Member");
    await prisma.membership.create({ data: { projectId: b, userId: max.id, role: "MEMBER" } });
    const mB = await membershipId(b, max.id);
    const invB = await createInviteToken(owner, b, "nina@example.test", "Reviewer");

    const snapshot = async () => ({
      pages: await prisma.page.findMany({ orderBy: { id: "asc" } }),
      feedback: await prisma.feedback.findMany({ orderBy: { id: "asc" } }),
      replies: await prisma.reply.findMany({ orderBy: { id: "asc" } }),
      invites: await prisma.invite.findMany({ orderBy: { id: "asc" } }),
      memberships: await prisma.membership.findMany({ orderBy: { id: "asc" } }),
    });
    const before = await snapshot();

    const fbParams = { projectId: a, feedbackId: fbB.id };
    const fbPath = `/api/projects/${a}/feedback/${fbB.id}`;
    const responses = [
      await call(feedbackItem().GET, fbPath, { claims: owner, params: fbParams }),
      await call(feedbackItem().PATCH, fbPath, {
        method: "PATCH",
        claims: owner,
        body: { status: "Resolved" },
        params: fbParams,
      }),
      await call(feedbackItem().PATCH, fbPath, {
        method: "PATCH",
        claims: owner,
        body: { anchor: { ...ANCHOR, selector: "#moved" } },
        params: fbParams,
      }),
      await call(replies().GET, `${fbPath}/replies`, { claims: owner, params: fbParams }),
      await call(replies().POST, `${fbPath}/replies`, {
        claims: owner,
        body: { body: "Mixed IDs" },
        params: fbParams,
      }),
      await call(feedbackList().GET, `/api/projects/${a}/feedback?pageId=${fbB.pageId}`, {
        claims: owner,
        params: { projectId: a },
      }),
      await call(invites().revoke, `/api/projects/${a}/invites/${invB.id}`, {
        method: "DELETE",
        claims: owner,
        params: { projectId: a, inviteId: invB.id },
      }),
      await call(memberships().changeRole, `/api/projects/${a}/memberships/${mB}`, {
        method: "PATCH",
        claims: owner,
        body: { role: "Owner" },
        params: { projectId: a, membershipId: mB },
      }),
      await call(memberships().remove, `/api/projects/${a}/memberships/${mB}`, {
        method: "DELETE",
        claims: owner,
        params: { projectId: a, membershipId: mB },
      }),
    ];
    for (const res of responses) {
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual(NOT_FOUND);
    }
    expect(await snapshot()).toEqual(before);

    // The same IDs under their own Project work.
    const own = await call(feedbackItem().GET, `/api/projects/${b}/feedback/${fbB.id}`, {
      claims: owner,
      params: { projectId: b, feedbackId: fbB.id },
    });
    expect(own.status).toBe(200);
    expect(((await own.json()) as { replyCount: number }).replyCount).toBe(1);
  });
});

describe("Feedback list mode on the database (Req 17.4, 21.1)", () => {
  type Row = {
    id: string;
    pageId: string;
    authorId: string;
    status: DbStatus;
    category: "BUG" | "DESIGN" | "CONTENT";
    createdAt: Date;
  };
  let owner: Claims;
  let projectId: string;
  let rows: Row[];
  let pageIds: string[];
  let authorIds: string[];

  beforeAll(async () => {
    await truncateAll(prisma);
    const ownerUser = await createUser(prisma, "Olive Owner");
    owner = await signIn(ownerUser, store);
    projectId = await createProject(owner, "Busy site");
    const other = await createProject(owner, "Other site");
    const member = await createUser(prisma, "Max Member");
    await prisma.membership.create({ data: { projectId, userId: member.id, role: "MEMBER" } });
    authorIds = [ownerUser.id, member.id];
    pageIds = [];
    for (const path of ["/pricing", "/about"]) {
      const page = await prisma.page.create({
        data: { projectId, canonicalUrl: `${SITE}${path}` },
      });
      pageIds.push(page.id);
    }
    const otherPage = await prisma.page.create({
      data: { projectId: other, canonicalUrl: `${SITE}/pricing` },
    });

    const statuses: DbStatus[] = ["OPEN", "IN_PROGRESS", "RESOLVED"];
    const categories = ["BUG", "DESIGN", "CONTENT"] as const;
    const base = Date.parse("2026-01-01T00:00:00.000Z");
    // 150 rows: an exact multiple of the page size. Every 3 rows share a creation time, so the
    // ID tie-break decides their order.
    rows = Array.from({ length: 150 }, (_, i) => ({
      id: randomUUID(),
      pageId: pageIds[i % 2] as string,
      authorId: authorIds[Math.floor(i / 2) % 2] as string,
      status: statuses[i % 3] as DbStatus,
      category: categories[Math.floor(i / 3) % 3] as Row["category"],
      createdAt: new Date(base + Math.floor(i / 3) * 1000),
    }));
    const insert = (r: Row, pinNumber: number) => ({
      ...r,
      pinNumber,
      title: "Generated",
      body: "Generated body",
      anchor: ANCHOR,
      resolvedAt: r.status === "RESOLVED" ? r.createdAt : null,
    });
    // Pin numbers only need to be unique per Page; the row index is unique overall.
    await prisma.feedback.createMany({
      data: rows.map((r, i) => insert(r, i + 1)).reverse(),
    });
    // Feedback of another Project, at the same times, never appears.
    await prisma.feedback.createMany({
      data: rows
        .slice(0, 20)
        .map((r, i) => insert({ ...r, id: randomUUID(), pageId: otherPage.id }, i + 1)),
    });
  });

  async function collect(query: Record<string, string>) {
    const ids: string[] = [];
    const sizes: number[] = [];
    let cursor: string | undefined;
    for (let round = 0; round < 10; round += 1) {
      const search = new URLSearchParams(query);
      if (cursor !== undefined) search.set("cursor", cursor);
      const qs = search.toString();
      const res = await call(
        feedbackList().GET,
        `/api/projects/${projectId}/feedback${qs === "" ? "" : `?${qs}`}`,
        { claims: owner, params: { projectId } },
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as { items: { id: string }[]; nextCursor?: string };
      ids.push(...body.items.map((item) => item.id));
      sizes.push(body.items.length);
      if (body.nextCursor === undefined) return { ids, sizes };
      cursor = body.nextCursor;
    }
    throw new Error("pagination did not end");
  }

  const expected = (match: (r: Row) => boolean) =>
    rows
      .filter(match)
      .sort(compareFeedbackDesc)
      .map((r) => r.id);

  it("pages through every row once, newest first, with no cursor after the last page", async () => {
    const { ids, sizes } = await collect({});
    expect(sizes).toEqual([50, 50, 50]);
    expect(ids).toEqual(expected(() => true));
  });

  it("applies the filters in SQL across pages", async () => {
    const cases: [Record<string, string>, (r: Row) => boolean][] = [
      [{ status: "Open" }, (r) => r.status === "OPEN"],
      [
        { category: "Bug", authorId: authorIds[1] as string },
        (r) => r.category === "BUG" && r.authorId === authorIds[1],
      ],
      [
        { pageId: pageIds[0] as string, status: "Resolved" },
        (r) => r.pageId === pageIds[0] && r.status === "RESOLVED",
      ],
      [{ pageId: pageIds[1] as string }, (r) => r.pageId === pageIds[1]],
    ];
    for (const [query, match] of cases) {
      const { ids, sizes } = await collect(query);
      expect(ids).toEqual(expected(match));
      expect(Math.max(...sizes)).toBeLessThanOrEqual(50);
    }
  });
});

describe("Reply ordering in SQL (Req 19.4)", () => {
  it("returns Replies by creation time, then ID, ascending", async () => {
    await truncateAll(prisma);
    const ownerUser = await createUser(prisma, "Olive Owner");
    const owner = await signIn(ownerUser, store);
    const projectId = await createProject(owner, "Site");
    const fb = await createFeedback(owner, projectId);
    const t0 = Date.parse("2026-02-01T10:00:00.000Z");
    const offsets = [0, 0, 0, 0, 5, 5, 5, 9];
    const stored = offsets.map((offset) => ({
      id: randomUUID(),
      feedbackId: fb.id,
      authorId: ownerUser.id,
      body: `Reply at +${offset}ms`,
      createdAt: new Date(t0 + offset),
    }));
    // Inserted newest first, so physical order differs from thread order.
    await prisma.reply.createMany({ data: [...stored].reverse() });
    const want = orderThread(stored).map((r) => r.id);

    expect((await replyRepo.listReplies(fb.id)).map((r) => r.id)).toEqual(want);

    const params = { projectId, feedbackId: fb.id };
    const path = `/api/projects/${projectId}/feedback/${fb.id}/replies`;
    const created = await call(replies().POST, path, {
      claims: owner,
      body: { body: "  Newest  " },
      params,
    });
    expect(created.status).toBe(201);
    const newest = (await created.json()) as { id: string; body: string; authorId: string };
    expect(newest).toMatchObject({ body: "Newest", authorId: ownerUser.id });

    const res = await call(replies().GET, path, { claims: owner, params });
    expect(res.status).toBe(200);
    const items = ((await res.json()) as { items: { id: string }[] }).items;
    expect(items.map((r) => r.id)).toEqual([...want, newest.id]);
  });
});

describe("Status changes on the database (Req 20.1 to 20.4)", () => {
  let owner: Claims;
  let projectId: string;
  let feedbackId: string;

  beforeEach(async () => {
    await truncateAll(prisma);
    owner = await signIn(await createUser(prisma, "Olive Owner"), store);
    projectId = await createProject(owner, "Site");
    feedbackId = (await createFeedback(owner, projectId)).id;
  });

  const patch = (repo: FeedbackRepo, status: string) =>
    call(feedbackItem(repo).PATCH, `/api/projects/${projectId}/feedback/${feedbackId}`, {
      method: "PATCH",
      claims: owner,
      body: { status },
      params: { projectId, feedbackId },
    });

  const stored = () =>
    prisma.feedback.findUniqueOrThrow({
      where: { id: feedbackId },
      select: { status: true, resolvedAt: true },
    });

  it("sets resolvedAt on Resolved and clears it on reopen, within the CHECK", async () => {
    const resolved = await patch(feedbackRepo, "Resolved");
    expect(resolved.status).toBe(200);
    const row = await stored();
    expect(row.status).toBe("RESOLVED");
    expect(row.resolvedAt).not.toBeNull();
    expect(((await resolved.json()) as { resolvedAt: string }).resolvedAt).toBe(
      row.resolvedAt?.toISOString(),
    );

    expect((await patch(feedbackRepo, "Open")).status).toBe(200);
    expect(await stored()).toEqual({ status: "OPEN", resolvedAt: null });
  });

  it("gives 409 and writes nothing when the Status changed after it was read", async () => {
    // Another request commits a Status change between this request's read and its write.
    const racing: FeedbackRepo = {
      ...feedbackRepo,
      async findFeedback(pid, fid) {
        const row = await feedbackRepo.findFeedback(pid, fid);
        await prisma.feedback.update({ where: { id: fid }, data: { status: "IN_PROGRESS" } });
        return row;
      },
    };
    const res = await patch(racing, "Resolved");
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("status_conflict");
    expect(await stored()).toEqual({ status: "IN_PROGRESS", resolvedAt: null });
  });

  it("keeps resolvedAt consistent with the Status under concurrent PATCH requests", async () => {
    const results = await Promise.all([
      patch(feedbackRepo, "Resolved"),
      patch(feedbackRepo, STATUSES[1]),
      patch(feedbackRepo, "Resolved"),
    ]);
    for (const res of results) expect([200, 409]).toContain(res.status);
    expect(results.some((res) => res.status === 200)).toBe(true);
    const row = await stored();
    expect(row.resolvedAt !== null).toBe(row.status === "RESOLVED");
  });
});

describe("Content_Edit and Priority on the database (Req 6.4, 9.7, 9.10)", () => {
  let owner: Claims;
  let projectId: string;
  let feedbackId: string;

  beforeEach(async () => {
    await truncateAll(prisma);
    owner = await signIn(await createUser(prisma, "Olive Owner"), store);
    projectId = await createProject(owner, "Site");
    feedbackId = (await createFeedback(owner, projectId)).id;
  });

  const patch = (body: unknown) =>
    call(feedbackItem().PATCH, `/api/projects/${projectId}/feedback/${feedbackId}`, {
      method: "PATCH",
      claims: owner,
      body,
      params: { projectId, feedbackId },
    });

  const revisions = () =>
    prisma.revision.findMany({
      where: { feedbackId },
      orderBy: { version: "asc" },
      select: { version: true, title: true, body: true, category: true },
    });

  it("saves the content and Revision 2 together, then gives 409 to a stale version", async () => {
    const edit = { title: "Edited title", body: "Edited body", category: "Design" };
    const res = await patch({ ...edit, expectedVersion: 1 });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ...edit, contentVersion: 2 });
    const row = await prisma.feedback.findUniqueOrThrow({
      where: { id: feedbackId },
      select: { contentVersion: true, editedAt: true },
    });
    expect(row.contentVersion).toBe(2);
    expect(row.editedAt).not.toBeNull();
    expect((await revisions()).map((r) => r.version)).toEqual([1, 2]);
    expect((await revisions())[1]).toEqual({ version: 2, ...edit, category: "DESIGN" });

    const stale = await patch({ title: "Lost", body: "Lost", category: "Bug", expectedVersion: 1 });
    expect(stale.status).toBe(409);
    const body = (await stale.json()) as { error: { code: string }; current: { title: string } };
    expect(body.error.code).toBe("version_conflict");
    expect(body.current.title).toBe(edit.title);
    expect(await revisions()).toHaveLength(2);
  });

  it("changes Priority without touching Content_Version or the Revisions", async () => {
    const res = await patch({ priority: "Urgent" });
    expect(res.status).toBe(200);
    expect(
      await prisma.feedback.findUniqueOrThrow({
        where: { id: feedbackId },
        select: { priority: true, contentVersion: true, editedAt: true },
      }),
    ).toEqual({ priority: "URGENT", contentVersion: 1, editedAt: null });
    expect(await revisions()).toHaveLength(1);
  });
});

describe("Invites on the database (Req 22.3, 22.6, 22.7, 22.8)", () => {
  let owner: Claims;
  let projectId: string;

  beforeEach(async () => {
    await truncateAll(prisma);
    owner = await signIn(await createUser(prisma, "Olive Owner"), store);
    projectId = await createProject(owner, "Site");
  });

  it("keeps the existing Role when a member accepts an Invite", async () => {
    const max = await createUser(prisma, "Max Member");
    await prisma.membership.create({ data: { projectId, userId: max.id, role: "MEMBER" } });
    const invite = await createInviteToken(owner, projectId, max.email, "Reviewer");

    const res = await acceptCall(await signIn(max, store), invite.token);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ projectId, role: "Member" });
    expect(
      await prisma.membership.findMany({
        where: { projectId, userId: max.id },
        select: { role: true },
      }),
    ).toEqual([{ role: "MEMBER" }]);
    const stored = await prisma.invite.findUniqueOrThrow({ where: { id: invite.id } });
    expect(stored.acceptedAt).not.toBeNull();
  });

  it("makes a revoked Invite invalid for show and accept", async () => {
    const nina = await createUser(prisma, "Nina New");
    const ninaClaims = await signIn(nina, store);
    const invite = await createInviteToken(owner, projectId, nina.email, "Member");

    const revoked = await call(
      invites().revoke,
      `/api/projects/${projectId}/invites/${invite.id}`,
      {
        method: "DELETE",
        claims: owner,
        params: { projectId, inviteId: invite.id },
      },
    );
    expect(revoked.status).toBe(204);
    expect(await prisma.invite.count()).toBe(0);

    const show = await call(invites().show, `/api/invites/${invite.token}`, {
      claims: ninaClaims,
      params: { token: invite.token },
    });
    const accept = await acceptCall(ninaClaims, invite.token);
    for (const res of [show, accept]) {
      expect(res.status).toBe(410);
      expect(await res.json()).toEqual(INVITE_INVALID);
    }
    expect(await prisma.membership.count({ where: { userId: nina.id } })).toBe(0);
  });

  it("lets exactly one of two concurrent accepts win; the other gets 410", async () => {
    const nina = await createUser(prisma, "Nina New");
    const ninaClaims = await signIn(nina, store);
    const invite = await createInviteToken(owner, projectId, nina.email, "Reviewer");

    const results = await Promise.all([
      acceptCall(ninaClaims, invite.token),
      acceptCall(ninaClaims, invite.token),
    ]);
    expect(results.map((res) => res.status).sort()).toEqual([200, 410]);
    expect(
      await prisma.membership.findMany({ where: { userId: nina.id }, select: { role: true } }),
    ).toEqual([{ role: "REVIEWER" }]);
  });

  it("makes a second accept wait for the Invite row lock, then see it accepted", async () => {
    const nina = await createUser(prisma, "Nina New");
    const invite = await createInviteToken(owner, projectId, nina.email, "Member");
    const gate = lockGate();
    const gated: InviteRepo = {
      ...inviteRepo,
      acceptTransaction: (fn) =>
        prisma.$transaction((tx) => {
          const inner = prismaInviteAcceptTx(tx);
          return fn({
            ...inner,
            async lockInviteByTokenHash(hash) {
              const row = await inner.lockInviteByTokenHash(hash);
              gate.markLocked();
              await gate.released;
              return row;
            },
          });
        }),
    };

    const now = new Date();
    const first = track(acceptInvite(gated, nina.id, invite.token, now));
    await gate.locked;
    const second = track(acceptInvite(inviteRepo, nina.id, invite.token, now));
    await sleep(300);
    expect(second.settled()).toBe(false);
    gate.release();

    expect(await first.result).toEqual({ ok: true, value: { projectId, role: "Member" } });
    const late = await second.result;
    expect(late.ok).toBe(false);
    expect(late.ok ? null : late.error).toBeInstanceOf(InviteInvalid);
    expect(await prisma.membership.count({ where: { userId: nina.id } })).toBe(1);
  });
});

describe("last-Owner protection on the database (Req 23.4)", () => {
  let olive: AuthUser;
  let max: AuthUser;
  let oliveClaims: Claims;
  let maxClaims: Claims;
  let projectId: string;
  let mOlive: string;
  let mMax: string;

  beforeEach(async () => {
    await truncateAll(prisma);
    olive = await createUser(prisma, "Olive Owner");
    max = await createUser(prisma, "Max Owner");
    oliveClaims = await signIn(olive, store);
    maxClaims = await signIn(max, store);
    projectId = await createProject(oliveClaims, "Site");
    await prisma.membership.create({ data: { projectId, userId: max.id, role: "OWNER" } });
    mOlive = await membershipId(projectId, olive.id);
    mMax = await membershipId(projectId, max.id);
  });

  function gatedRepo(gate: ReturnType<typeof lockGate>): MembershipRepo {
    return {
      ...membershipRepo,
      changeTransaction: (fn) =>
        prisma.$transaction((tx) => {
          const inner = prismaMembershipChangeTx(tx);
          return fn({
            ...inner,
            async lockProject(pid) {
              const ok = await inner.lockProject(pid);
              gate.markLocked();
              await gate.released;
              return ok;
            },
          });
        }),
    };
  }

  it("serializes two demotions of the last two Owners on the Project row lock", async () => {
    const gate = lockGate();
    const first = track(changeMembershipRole(gatedRepo(gate), projectId, mMax, "Member"));
    await gate.locked;
    const second = track(changeMembershipRole(membershipRepo, projectId, mOlive, "Member"));
    await sleep(300);
    expect(second.settled()).toBe(false);
    gate.release();

    const won = await first.result;
    expect(won.ok && won.value.role).toBe("Member");
    const lost = await second.result;
    expect(lost.ok ? null : lost.error).toBeInstanceOf(LastOwner);
    const roles = await prisma.membership.findMany({
      where: { projectId },
      select: { id: true, role: true },
    });
    expect(Object.fromEntries(roles.map((m) => [m.id, m.role]))).toEqual({
      [mOlive]: "OWNER",
      [mMax]: "MEMBER",
    });
  });

  it("lets at most one of concurrent demotions and removals succeed, in repeated rounds", async () => {
    for (let round = 0; round < 5; round += 1) {
      await prisma.membership.updateMany({ where: { projectId }, data: { role: "OWNER" } });
      const results = await Promise.all(
        [
          round % 2 === 0
            ? changeMembershipRole(membershipRepo, projectId, mOlive, "Reviewer")
            : removeMembership(membershipRepo, projectId, mOlive),
          changeMembershipRole(membershipRepo, projectId, mMax, "Member"),
        ].map((p) => track(p as Promise<unknown>).result),
      );
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      const failed = results.find((r) => !r.ok);
      expect(failed && !failed.ok ? failed.error : null).toBeInstanceOf(LastOwner);
      expect(await ownerCount(projectId)).toBe(1);
      // Restore a removed Membership for the next round.
      if (!(await prisma.membership.findUnique({ where: { id: mOlive } }))) {
        await prisma.membership.create({
          data: { id: mOlive, projectId, userId: olive.id, role: "OWNER" },
        });
      }
    }
  });

  it("never leaves zero Owners when two Owners demote each other through the routes", async () => {
    const demote = (claims: Claims, mid: string) =>
      call(memberships().changeRole, `/api/projects/${projectId}/memberships/${mid}`, {
        method: "PATCH",
        claims,
        body: { role: "Member" },
        params: { projectId, membershipId: mid },
      });
    const results = await Promise.all([demote(oliveClaims, mMax), demote(maxClaims, mOlive)]);
    const statuses = results.map((res) => res.status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(1);
    // The loser either passed the guard first (409) or saw its own demotion already (403).
    for (const s of statuses.filter((s) => s !== 200)) expect([403, 409]).toContain(s);
    expect(await ownerCount(projectId)).toBe(1);
  });
});
