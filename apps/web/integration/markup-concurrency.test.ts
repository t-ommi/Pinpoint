// Database concurrency tests for the Markup_Version check (annotation-tools Req 20.4, 20.6,
// 20.13). Requests run through the real `PATCH` route handler, Permission_Guard and write rate
// limiter with the Prisma implementations bound to TEST_DATABASE_URL. Runs only through
// `pnpm test:db`.
//
// How the two requests are made to overlap:
// - Each reviewer has their own Prisma client, so each request runs on its own pool and
//   connection.
// - The reviewers are different Users. The write rate limiter takes a per-User advisory lock for
//   the whole request transaction, which would otherwise run one User's writes one after the
//   other.
// - A third connection holds `SELECT ... FOR UPDATE` on the Feedback row until both requests are
//   seen waiting in `pg_stat_activity` on their `UPDATE`. Both have then read the same
//   Markup_Version and sent their conditional `UPDATE`, so the release makes PostgreSQL decide
//   between two truly concurrent writers.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { createPrismaAuthStore } from "@/server/auth-core";
import type { AuthStore, AuthUser } from "@/server/auth-core";
import { fixedDb } from "@/server/db-source";
import { feedbackCollectionRoutes, feedbackItemRoutes } from "@/server/routes/feedback";
import { projectCollectionRoutes } from "@/server/routes/projects";
import { createPrismaFeedbackRepo } from "@/server/services/feedback";
import { createPrismaProjectRepo } from "@/server/services/projects";
import { createTestClient } from "../../../prisma/integration/test-database";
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
const ROUNDS = 20;

/** One reviewer: a User, their claims and the PATCH route on their own Prisma client. */
type Reviewer = {
  user: AuthUser;
  claims: Claims;
  patch: (projectId: string, feedbackId: string, body: unknown) => Promise<Response>;
};

let prisma: PrismaClient;
let store: AuthStore;
let secondClient: PrismaClient;
let secondStore: AuthStore;

beforeAll(() => {
  ({ prisma, store } = openTestDatabase());
  secondClient = createTestClient();
  secondStore = createPrismaAuthStore(fixedDb(secondClient));
});

afterAll(async () => {
  await Promise.all([prisma.$disconnect(), secondClient.$disconnect()]);
});

function patchOn(client: PrismaClient, clientStore: AuthStore, claims: Claims) {
  const deps = routeDeps(client, clientStore);
  const routes = feedbackItemRoutes(createPrismaFeedbackRepo(fixedDb(client)), deps);
  return (projectId: string, feedbackId: string, body: unknown) =>
    call(routes.PATCH, `/api/projects/${projectId}/feedback/${feedbackId}`, {
      method: "PATCH",
      claims,
      body,
      params: { projectId, feedbackId },
    });
}

async function reviewer(
  name: string,
  client: PrismaClient,
  clientStore: AuthStore,
): Promise<Reviewer> {
  const user = await createUser(prisma, name);
  const claims = await signIn(user, clientStore);
  return { user, claims, patch: patchOn(client, clientStore, claims) };
}

/** A Project owned by `owner`, with `member` as a Member, and one element Feedback by `owner`. */
async function projectWithFeedback(
  owner: Reviewer,
  member: Reviewer,
): Promise<{ projectId: string; feedbackId: string }> {
  const deps = routeDeps(prisma, store);
  const created = await call(
    projectCollectionRoutes(createPrismaProjectRepo(fixedDb(prisma)), deps).POST,
    "/api/projects",
    { claims: owner.claims, body: { name: "Site", baseUrl: `${SITE}/` } },
  );
  expect(created.status).toBe(201);
  const projectId = ((await created.json()) as { id: string }).id;
  await prisma.membership.create({ data: { projectId, userId: member.user.id, role: "MEMBER" } });

  const feedbackRoutes = feedbackCollectionRoutes(createPrismaFeedbackRepo(fixedDb(prisma)), deps, {
    cursorSecret: () => CURSOR_SECRET,
  });
  const res = await call(feedbackRoutes.POST, `/api/projects/${projectId}/feedback`, {
    claims: owner.claims,
    body: feedbackBody(),
    params: { projectId },
  });
  expect(res.status).toBe(201);
  const feedback = (await res.json()) as { id: string; markupVersion: number };
  expect(feedback.markupVersion).toBe(1);
  return { projectId, feedbackId: feedback.id };
}

type Box = [number, number, number, number];

/** A Markup_Edit body: the Anchor plus an Area whose box tells the two writers apart. */
function markupBody(box: Box, expectedMarkupVersion: number) {
  return {
    anchor: ANCHOR,
    area: { version: 1, box, shape: [], arrows: [[0.1, 0.1, 0.9, 0.9]] },
    expectedMarkupVersion,
  };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Takes the Feedback row lock on `prisma` in its own transaction and keeps it until `release()`.
 * Resolves once the lock is held.
 */
async function holdRowLock(feedbackId: string) {
  let markLocked!: () => void;
  let release!: () => void;
  const locked = new Promise<void>((resolve) => (markLocked = resolve));
  const released = new Promise<void>((resolve) => (release = resolve));
  const done = prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Feedback" WHERE "id" = ${feedbackId}::uuid FOR UPDATE`;
      markLocked();
      await released;
    },
    { maxWait: 10_000, timeout: 60_000 },
  );
  await Promise.race([
    locked,
    done.then(() => {
      throw new Error("The row lock transaction ended before it took the lock.");
    }),
  ]);
  return { release, done };
}

/** Backends other than this one that wait on a lock while running an `UPDATE` of Feedback. */
async function blockedFeedbackUpdates(): Promise<number> {
  const [row] = await prisma.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS "n"
      FROM pg_stat_activity
     WHERE datname = current_database()
       AND pid <> pg_backend_pid()
       AND wait_event_type = 'Lock'
       AND query ILIKE 'UPDATE%"Feedback"%'`;
  return row?.n ?? 0;
}

async function waitForBlockedUpdates(count: number, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const blocked = await blockedFeedbackUpdates();
    if (blocked >= count) return;
    if (Date.now() > deadline) {
      throw new Error(`Only ${blocked} of ${count} Feedback UPDATEs waited on the row lock.`);
    }
    await sleep(25);
  }
}

type PatchResult = { status: number; body: Record<string, unknown> };

async function read(res: Response): Promise<PatchResult> {
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe("concurrent Markup PATCHes with the same expectedMarkupVersion (Req 20.6, 20.13)", () => {
  let owner: Reviewer;
  let member: Reviewer;
  let projectId: string;
  let feedbackId: string;

  beforeEach(async () => {
    await truncateAll(prisma);
    owner = await reviewer("Olive Owner", prisma, store);
    member = await reviewer("Max Member", secondClient, secondStore);
    ({ projectId, feedbackId } = await projectWithFeedback(owner, member));
  });

  it(`lets exactly one of two overlapping writers succeed, ${ROUNDS} times in a row`, async () => {
    const boxes: Record<"owner" | "member", Box> = {
      owner: [0.1, 0.1, 0.2, 0.2],
      member: [0.5, 0.5, 0.3, 0.3],
    };
    const wins = { owner: 0, member: 0 };

    for (let round = 0; round < ROUNDS; round += 1) {
      const version = round + 1;
      const lock = await holdRowLock(feedbackId);
      let results: [PatchResult, PatchResult];
      try {
        const pending = Promise.all([
          owner.patch(projectId, feedbackId, markupBody(boxes.owner, version)).then(read),
          member.patch(projectId, feedbackId, markupBody(boxes.member, version)).then(read),
        ]);
        // Keep a rejection from going unhandled while the lock is held.
        pending.catch(() => undefined);
        await waitForBlockedUpdates(2);
        lock.release();
        await lock.done;
        results = await pending;
      } finally {
        lock.release();
      }

      const context = `round ${round + 1}`;
      expect(results.map((r) => r.status).sort(), context).toEqual([200, 409]);
      const winnerIndex = results.findIndex((r) => r.status === 200);
      const winner = winnerIndex === 0 ? "owner" : "member";
      const ok = results[winnerIndex] as PatchResult;
      const conflict = results[1 - winnerIndex] as PatchResult;
      wins[winner] += 1;

      expect(ok.body, context).toMatchObject({
        markupVersion: version + 1,
        area: { box: boxes[winner] },
      });
      const error = conflict.body.error as { code: string; current: Record<string, unknown> };
      expect(error.code, context).toBe("markup_conflict");
      expect(error.current, context).toMatchObject({
        id: feedbackId,
        markupVersion: version + 1,
        area: { box: boxes[winner] },
        anchor: ANCHOR,
      });

      const stored = await prisma.feedback.findUniqueOrThrow({
        where: { id: feedbackId },
        select: { markupVersion: true, area: true, markupEditedAt: true },
      });
      expect(stored.markupVersion, context).toBe(version + 1);
      expect(stored.area, context).toMatchObject({ box: boxes[winner] });
      expect(stored.markupEditedAt, context).not.toBeNull();
    }

    console.info(`[markup concurrency] wins over ${ROUNDS} rounds: ${JSON.stringify(wins)}`);
    expect(wins.owner + wins.member).toBe(ROUNDS);
  }, 300_000);
});

describe("a Status change between two Markup PATCHes (Req 20.4)", () => {
  it("leaves the Markup_Version unchanged, so the next Markup PATCH has no conflict", async () => {
    await truncateAll(prisma);
    const owner = await reviewer("Olive Owner", prisma, store);
    const member = await reviewer("Max Member", secondClient, secondStore);
    const { projectId, feedbackId } = await projectWithFeedback(owner, member);

    const first = await read(
      await owner.patch(projectId, feedbackId, markupBody([0.1, 0.1, 0.2, 0.2], 1)),
    );
    expect(first.status).toBe(200);
    expect(first.body.markupVersion).toBe(2);
    const editedAt = first.body.markupEditedAt;

    const status = await read(await member.patch(projectId, feedbackId, { status: "Resolved" }));
    expect(status.status).toBe(200);
    expect(status.body).toMatchObject({
      status: "Resolved",
      markupVersion: 2,
      markupEditedAt: editedAt,
    });
    const afterStatus = await prisma.feedback.findUniqueOrThrow({
      where: { id: feedbackId },
      select: { status: true, markupVersion: true },
    });
    expect(afterStatus).toEqual({ status: "RESOLVED", markupVersion: 2 });

    // The second writer still holds the version from before the Status change.
    const second = await read(
      await member.patch(projectId, feedbackId, markupBody([0.5, 0.5, 0.3, 0.3], 2)),
    );
    expect(second.status).toBe(200);
    expect(second.body).toMatchObject({
      status: "Resolved",
      markupVersion: 3,
      area: { box: [0.5, 0.5, 0.3, 0.3] },
    });
    const stored = await prisma.feedback.findUniqueOrThrow({
      where: { id: feedbackId },
      select: { status: true, markupVersion: true },
    });
    expect(stored).toEqual({ status: "RESOLVED", markupVersion: 3 });
  });
});
