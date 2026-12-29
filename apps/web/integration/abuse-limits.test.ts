// Database integration tests for the write limit and failed-write rollback (Req 31.4, 31.5,
// 31.8). Requests run through the real route handlers with the Prisma rate limiter bound to
// TEST_DATABASE_URL, so the advisory lock, the RateLimitHit rows and the handler's writes share
// one transaction. Runs only through `pnpm test:db`.
import { STATUSES } from "@pinpoint/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type { AuthStore, AuthUser } from "@/server/auth-core";
import { fixedDb } from "@/server/db-source";
import type { RouteDeps } from "@/server/http";
import { INTERNAL_ERROR_BODY } from "@/server/http";
import { WRITE_LIMIT, WRITE_WINDOW_MS } from "@/server/rate-limit";
import { feedbackCollectionRoutes, feedbackItemRoutes } from "@/server/routes/feedback";
import { inviteRoutes } from "@/server/routes/invites";
import { projectCollectionRoutes } from "@/server/routes/projects";
import { replyRoutes } from "@/server/routes/replies";
import { createPrismaFeedbackRepo } from "@/server/services/feedback";
import type { FeedbackRepo } from "@/server/services/feedback";
import { createPrismaInviteRepo } from "@/server/services/invites";
import { createPrismaProjectRepo } from "@/server/services/projects";
import { createPrismaReplyRepo } from "@/server/services/replies";
import {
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

let prisma: PrismaClient;
let store: AuthStore;
let feedbackRepo: FeedbackRepo;

/** The injected clock every request reads through `RouteDeps.now`. */
let clock: Date;
let deps: RouteDeps;

let owner: AuthUser;
let ownerClaims: Claims;
let member: AuthUser;
let memberClaims: Claims;
let projectId: string;

beforeAll(() => {
  ({ prisma, store } = openTestDatabase());
  feedbackRepo = createPrismaFeedbackRepo(fixedDb(prisma));
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await truncateAll(prisma);
  clock = new Date();
  deps = routeDeps(prisma, store, { now: () => clock });
  owner = await createUser(prisma, "Olive Owner");
  ownerClaims = await signIn(owner, store, clock);
  member = await createUser(prisma, "Max Member");
  memberClaims = await signIn(member, store, clock);
  const res = await call(
    projectCollectionRoutes(createPrismaProjectRepo(fixedDb(prisma)), deps).POST,
    "/api/projects",
    { claims: ownerClaims, body: { name: "Site", baseUrl: `${SITE}/` } },
  );
  expect(res.status).toBe(201);
  projectId = ((await res.json()) as { id: string }).id;
  await prisma.membership.create({ data: { projectId, userId: member.id, role: "MEMBER" } });
});

// ---------------------------------------------------------------------------------------------
// Helpers

const advance = (ms: number) => {
  clock = new Date(clock.getTime() + ms);
};

function postFeedback(
  claims: Claims,
  path = "/pricing",
  repo: FeedbackRepo = feedbackRepo,
): Promise<Response> {
  return call(feedbackCollectionRoutes(repo, deps).POST, `/api/projects/${projectId}/feedback`, {
    claims,
    body: { ...feedbackBody(), pageUrl: `${SITE}${path}` },
    params: { projectId },
  });
}

function patchFeedback(claims: Claims, feedbackId: string, status: string): Promise<Response> {
  return call(
    feedbackItemRoutes(feedbackRepo, deps).PATCH,
    `/api/projects/${projectId}/feedback/${feedbackId}`,
    { method: "PATCH", claims, body: { status }, params: { projectId, feedbackId } },
  );
}

function postReply(claims: Claims, feedbackId: string): Promise<Response> {
  return call(
    replyRoutes(createPrismaReplyRepo(fixedDb(prisma)), deps).POST,
    `/api/projects/${projectId}/feedback/${feedbackId}/replies`,
    { claims, body: { body: "A reply" }, params: { projectId, feedbackId } },
  );
}

const invites = () => inviteRoutes(createPrismaInviteRepo(fixedDb(prisma)), deps);

function createInvite(claims: Claims, email: string): Promise<Response> {
  return call(invites().create, `/api/projects/${projectId}/invites`, {
    claims,
    body: { email, role: "Reviewer" },
    params: { projectId },
  });
}

function revokeInvite(claims: Claims, inviteId: string): Promise<Response> {
  return call(invites().revoke, `/api/projects/${projectId}/invites/${inviteId}`, {
    method: "DELETE",
    claims,
    params: { projectId, inviteId },
  });
}

const hitCount = (userId: string) => prisma.rateLimitHit.count({ where: { userId } });

/** Every row a rate-limited write could touch, for before/after comparisons. */
async function snapshot() {
  return {
    pages: await prisma.page.findMany({ orderBy: { id: "asc" } }),
    feedback: await prisma.feedback.findMany({ orderBy: { id: "asc" } }),
    replies: await prisma.reply.findMany({ orderBy: { id: "asc" } }),
    invites: await prisma.invite.findMany({ orderBy: { id: "asc" } }),
    hits: await prisma.rateLimitHit.findMany({ orderBy: { id: "asc" } }),
  };
}

async function expectRateLimited(res: Response, retryAfter: number): Promise<void> {
  expect(res.status).toBe(429);
  expect(res.headers.get("retry-after")).toBe(String(retryAfter));
  expect(((await res.json()) as { error: { code: string } }).error.code).toBe("rate_limited");
}

// ---------------------------------------------------------------------------------------------

describe("write limit on the database (Req 31.4, 31.5)", () => {
  it("accepts 30 writes in 60 s, rejects the 31st with 429 and writes nothing for it", async () => {
    for (let i = 0; i < WRITE_LIMIT; i += 1) {
      const res = await postFeedback(ownerClaims);
      expect(res.status).toBe(201);
    }
    expect(await prisma.feedback.count()).toBe(WRITE_LIMIT);
    expect(await hitCount(owner.id)).toBe(WRITE_LIMIT);

    const before = await snapshot();
    // A new Page URL, so a leaked write would show up as a new Page row too.
    await expectRateLimited(await postFeedback(ownerClaims, "/brand-new"), 60);
    advance(30_000);
    await expectRateLimited(await postFeedback(ownerClaims, "/brand-new"), 30);
    expect(await snapshot()).toEqual(before);

    // Another User has their own limit.
    expect((await postFeedback(memberClaims)).status).toBe(201);
    expect(await hitCount(member.id)).toBe(1);
  });

  it("counts Feedback, Reply and Invite writes toward one shared limit", async () => {
    const first = await postFeedback(ownerClaims);
    expect(first.status).toBe(201);
    const feedbackId = ((await first.json()) as { id: string }).id;
    const statuses: number[] = [];
    // 1 + 9 Feedback POST + 5 PATCH + 10 Reply + 3 Invite create + 2 revoke = 30 writes.
    for (let i = 0; i < 9; i += 1) statuses.push((await postFeedback(ownerClaims)).status);
    for (let i = 0; i < 5; i += 1) {
      statuses.push(
        (await patchFeedback(ownerClaims, feedbackId, i % 2 ? "Open" : "Resolved")).status,
      );
    }
    for (let i = 0; i < 10; i += 1)
      statuses.push((await postReply(ownerClaims, feedbackId)).status);
    const inviteIds: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const res = await createInvite(ownerClaims, `guest-${i}@example.test`);
      statuses.push(res.status);
      inviteIds.push(((await res.json()) as { id: string }).id);
    }
    for (const id of inviteIds.slice(0, 2))
      statuses.push((await revokeInvite(ownerClaims, id)).status);
    expect(statuses.every((s) => s >= 200 && s < 300)).toBe(true);
    expect(await hitCount(owner.id)).toBe(WRITE_LIMIT);

    const before = await snapshot();
    const third = inviteIds[2] as string;
    const rejected = [
      await postFeedback(ownerClaims),
      await patchFeedback(ownerClaims, feedbackId, STATUSES[1]),
      await postReply(ownerClaims, feedbackId),
      await createInvite(ownerClaims, "late@example.test"),
      await revokeInvite(ownerClaims, third),
    ];
    for (const res of rejected) await expectRateLimited(res, 60);
    expect(await snapshot()).toEqual(before);
  });

  it("allows writes again once the window has passed and prunes the old hits", async () => {
    for (let i = 0; i < WRITE_LIMIT; i += 1) {
      expect((await postFeedback(ownerClaims)).status).toBe(201);
    }
    advance(WRITE_WINDOW_MS - 1);
    await expectRateLimited(await postFeedback(ownerClaims), 1);

    advance(1);
    expect((await postFeedback(ownerClaims)).status).toBe(201);
    const hits = await prisma.rateLimitHit.findMany({ where: { userId: owner.id } });
    expect(hits.map((h) => h.createdAt.getTime())).toEqual([clock.getTime()]);
  });

  it("never accepts more than 30 of 35 concurrent writes by one User", async () => {
    const results = await Promise.all(
      Array.from({ length: 35 }, (_, i) => postFeedback(ownerClaims, `/page-${i % 3}`)),
    );
    const statuses = results.map((res) => res.status);
    const unexpected = await Promise.all(
      results.filter((r) => r.status !== 201 && r.status !== 429).map((r) => r.text()),
    );
    expect(unexpected, "responses other than 201 and 429").toEqual([]);
    expect(statuses.filter((s) => s === 201)).toHaveLength(WRITE_LIMIT);
    expect(statuses.filter((s) => s === 429)).toHaveLength(35 - WRITE_LIMIT);
    for (const res of results.filter((r) => r.status === 429)) {
      expect(res.headers.get("retry-after")).toBe("60");
    }
    expect(await prisma.feedback.count()).toBe(WRITE_LIMIT);
    expect(await hitCount(owner.id)).toBe(WRITE_LIMIT);
    expect(await prisma.page.count()).toBe(3);
  });
});

describe("failed writes leave nothing behind (Req 31.8)", () => {
  /** The Prisma repository with a fault injected after one of its transaction's writes. */
  function faultyRepo(after: "upsertPage" | "createFeedback"): FeedbackRepo {
    return {
      ...feedbackRepo,
      transaction: (fn) =>
        feedbackRepo.transaction((tx) =>
          fn({
            async upsertPage(pid, url) {
              const page = await tx.upsertPage(pid, url);
              if (after === "upsertPage") throw new Error("injected fault after Page upsert");
              return page;
            },
            nextPinNumber: (pageId) => tx.nextPinNumber(pageId),
            async createFeedback(record) {
              const row = await tx.createFeedback(record);
              if (after === "createFeedback") throw new Error("injected fault after insert");
              return row;
            },
            createRevision: (record) => tx.createRevision(record),
            updateContent: (pid, fid, expected, update) =>
              tx.updateContent(pid, fid, expected, update),
          }),
        ),
    };
  }

  for (const after of ["upsertPage", "createFeedback"] as const) {
    it(`returns the generic 500 and rolls back everything when ${after} is followed by a fault`, async () => {
      const before = await snapshot();
      const res = await postFeedback(ownerClaims, "/faulty", faultyRepo(after));
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual(INTERNAL_ERROR_BODY);
      expect(await snapshot()).toEqual(before);
      expect(await prisma.page.count()).toBe(0);
      expect(await prisma.feedback.count()).toBe(0);
      expect(await hitCount(owner.id)).toBe(0);

      // The failed request used none of the limit: the same write then succeeds.
      expect((await postFeedback(ownerClaims, "/faulty")).status).toBe(201);
      expect(await hitCount(owner.id)).toBe(1);
    });
  }
});

describe("concurrent first writes to one Page (Req 31.8, 6.9)", () => {
  it("lets two Users create Feedback on the same new Page at once", async () => {
    for (let round = 0; round < 5; round += 1) {
      const path = `/new-${round}`;
      const results = await Promise.all([
        postFeedback(ownerClaims, path),
        postFeedback(memberClaims, path),
      ]);
      expect(results.map((res) => res.status)).toEqual([201, 201]);
      const bodies = (await Promise.all(results.map((res) => res.json()))) as {
        pageId: string;
      }[];
      expect(bodies[0]?.pageId).toBe(bodies[1]?.pageId);
      expect(await prisma.page.count({ where: { canonicalUrl: `${SITE}${path}` } })).toBe(1);
    }
  });
});
