// Database integration tests for schema integrity (Req 3.3 to 3.6, 3.11 to 3.13, 20.4, 23.5).
// Runs only through `pnpm test:db`, against TEST_DATABASE_URL migrated by global-setup.ts.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Prisma } from "../../apps/web/src/generated/prisma/client";
import type { PrismaClient } from "../../apps/web/src/generated/prisma/client";
import { createTestClient, runPrisma, runSeed, truncateAll } from "./test-database";

let prisma: PrismaClient;

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

const ANCHOR = { version: 1 } as const;

interface Fixture {
  readonly userId: string;
  readonly projectId: string;
  readonly pageId: string;
  readonly feedbackId: string;
  readonly membershipId: string;
}

async function createFixture(): Promise<Fixture> {
  const user = await prisma.user.create({
    data: { name: "Owner", email: `owner-${randomUUID()}@example.test`, passwordHash: "x" },
  });
  const project = await prisma.project.create({
    data: { ownerId: user.id, name: "P", baseUrl: "http://localhost:5173/", allowedOrigins: [] },
  });
  const membership = await prisma.membership.create({
    data: { projectId: project.id, userId: user.id, role: "OWNER" },
  });
  const page = await prisma.page.create({
    data: { projectId: project.id, canonicalUrl: "http://localhost:5173/" },
  });
  const feedback = await prisma.feedback.create({
    data: {
      pageId: page.id,
      authorId: user.id,
      title: "T",
      body: "B",
      category: "BUG",
      anchor: ANCHOR,
      pinNumber: 1,
    },
  });
  return {
    userId: user.id,
    projectId: project.id,
    pageId: page.id,
    feedbackId: feedback.id,
    membershipId: membership.id,
  };
}

async function rowCounts(): Promise<Record<string, number>> {
  const [users, projects, memberships, pages, feedback, replies, invites] = await Promise.all([
    prisma.user.count(),
    prisma.project.count(),
    prisma.membership.count(),
    prisma.page.count(),
    prisma.feedback.count(),
    prisma.reply.count(),
    prisma.invite.count(),
  ]);
  return { users, projects, memberships, pages, feedback, replies, invites };
}

/** Awaits a write that must fail and returns the Prisma error code plus searchable text. */
async function rejection(
  write: Promise<unknown>,
): Promise<{ code: string | undefined; text: string }> {
  try {
    await write;
  } catch (error) {
    const code = error instanceof Prisma.PrismaClientKnownRequestError ? error.code : undefined;
    const meta =
      error instanceof Prisma.PrismaClientKnownRequestError ? JSON.stringify(error.meta) : "";
    return { code, text: `${error instanceof Error ? error.message : String(error)} ${meta}` };
  }
  throw new Error("Expected the write to be rejected, but it succeeded.");
}

describe("constraints", () => {
  let fx: Fixture;

  beforeEach(async () => {
    await truncateAll(prisma);
    fx = await createFixture();
  });

  // Req 3.3, 3.4: every listed reference is a foreign key that rejects a missing target.
  it("rejects inserts whose foreign key points at a missing row and changes nothing", async () => {
    const missing = randomUUID();
    const before = await rowCounts();
    const writes: Array<[string, () => Promise<unknown>]> = [
      [
        "Project.ownerId",
        () =>
          prisma.project.create({ data: { ownerId: missing, name: "X", baseUrl: "http://x/" } }),
      ],
      [
        "Membership.projectId",
        () =>
          prisma.membership.create({
            data: { projectId: missing, userId: fx.userId, role: "MEMBER" },
          }),
      ],
      [
        "Membership.userId",
        () =>
          prisma.membership.create({
            data: { projectId: fx.projectId, userId: missing, role: "MEMBER" },
          }),
      ],
      [
        "Page.projectId",
        () => prisma.page.create({ data: { projectId: missing, canonicalUrl: "http://x/" } }),
      ],
      [
        "Feedback.pageId",
        () =>
          prisma.feedback.create({
            data: {
              pageId: missing,
              authorId: fx.userId,
              title: "T",
              body: "B",
              category: "BUG",
              anchor: ANCHOR,
              pinNumber: 2,
            },
          }),
      ],
      [
        "Feedback.authorId",
        () =>
          prisma.feedback.create({
            data: {
              pageId: fx.pageId,
              authorId: missing,
              title: "T",
              body: "B",
              category: "BUG",
              anchor: ANCHOR,
              pinNumber: 2,
            },
          }),
      ],
      [
        "Reply.feedbackId",
        () =>
          prisma.reply.create({ data: { feedbackId: missing, authorId: fx.userId, body: "R" } }),
      ],
      [
        "Reply.authorId",
        () =>
          prisma.reply.create({
            data: { feedbackId: fx.feedbackId, authorId: missing, body: "R" },
          }),
      ],
      [
        "Invite.projectId",
        () =>
          prisma.invite.create({
            data: {
              projectId: missing,
              invitedEmail: "a@example.test",
              role: "MEMBER",
              tokenHash: "a".repeat(64),
              expiresAt: new Date(),
            },
          }),
      ],
    ];
    for (const [reference, write] of writes) {
      const { code } = await rejection(write());
      expect(code, reference).toBe("P2003");
    }
    expect(await rowCounts()).toEqual(before);
  });

  it("rejects an update that repoints a foreign key at a missing row and keeps the row", async () => {
    const { code } = await rejection(
      prisma.membership.update({ where: { id: fx.membershipId }, data: { userId: randomUUID() } }),
    );
    expect(code).toBe("P2003");
    const row = await prisma.membership.findUniqueOrThrow({ where: { id: fx.membershipId } });
    expect(row.userId).toBe(fx.userId);
  });

  // Req 3.5, 23.5: at most one Membership per (projectId, userId).
  it("rejects a second Membership for the same Project and User", async () => {
    const { code } = await rejection(
      prisma.membership.create({
        data: { projectId: fx.projectId, userId: fx.userId, role: "REVIEWER" },
      }),
    );
    expect(code).toBe("P2002");
    const rows = await prisma.membership.findMany({ where: { projectId: fx.projectId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.role).toBe("OWNER");
  });

  it("rejects an update that would duplicate a Membership", async () => {
    const other = await prisma.user.create({
      data: { name: "M", email: "m@example.test", passwordHash: "x" },
    });
    const second = await prisma.membership.create({
      data: { projectId: fx.projectId, userId: other.id, role: "MEMBER" },
    });
    const { code } = await rejection(
      prisma.membership.update({ where: { id: second.id }, data: { userId: fx.userId } }),
    );
    expect(code).toBe("P2002");
    expect((await prisma.membership.findUniqueOrThrow({ where: { id: second.id } })).userId).toBe(
      other.id,
    );
  });

  // Req 3.6: at most one Page per (projectId, canonicalUrl).
  it("rejects a second Page with the same Project and Canonical_URL", async () => {
    const { code } = await rejection(
      prisma.page.create({
        data: { projectId: fx.projectId, canonicalUrl: "http://localhost:5173/", title: "Dup" },
      }),
    );
    expect(code).toBe("P2002");
    const rows = await prisma.page.findMany({ where: { projectId: fx.projectId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.title).toBeNull();
  });

  // Req 20.4: resolvedAt is non-null exactly when status is Resolved.
  it("enforces the resolvedAt CHECK on insert and update", async () => {
    const base = {
      pageId: fx.pageId,
      authorId: fx.userId,
      title: "T",
      body: "B",
      category: "BUG",
      anchor: ANCHOR,
      pinNumber: 2,
    } as const;
    const resolvedWithoutTime = await rejection(
      prisma.feedback.create({ data: { ...base, status: "RESOLVED" } }),
    );
    const openWithTime = await rejection(
      prisma.feedback.create({ data: { ...base, status: "OPEN", resolvedAt: new Date() } }),
    );
    const updateWithoutTime = await rejection(
      prisma.feedback.update({ where: { id: fx.feedbackId }, data: { status: "RESOLVED" } }),
    );
    for (const { text } of [resolvedWithoutTime, openWithTime, updateWithoutTime]) {
      expect(text).toContain("Feedback_resolvedAt_matches_status_check");
    }
    const row = await prisma.feedback.findUniqueOrThrow({ where: { id: fx.feedbackId } });
    expect(row).toMatchObject({ status: "OPEN", resolvedAt: null });
    expect(await prisma.feedback.count()).toBe(1);

    // The allowed combinations are accepted.
    await prisma.feedback.update({
      where: { id: fx.feedbackId },
      data: { status: "RESOLVED", resolvedAt: new Date() },
    });
    await prisma.feedback.update({
      where: { id: fx.feedbackId },
      data: { status: "IN_PROGRESS", resolvedAt: null },
    });
  });

  // Req 22.10: an Invite never grants the Owner Role.
  it("enforces the Invite Role CHECK", async () => {
    const invite = (role: "OWNER" | "MEMBER", tokenHash: string) =>
      prisma.invite.create({
        data: {
          projectId: fx.projectId,
          invitedEmail: "i@example.test",
          role,
          tokenHash,
          expiresAt: new Date(),
        },
      });
    const { text } = await rejection(invite("OWNER", "b".repeat(64)));
    expect(text).toContain("Invite_role_not_owner_check");
    expect(await prisma.invite.count()).toBe(0);
    await expect(invite("MEMBER", "c".repeat(64))).resolves.toMatchObject({ role: "MEMBER" });
  });
});

// Req 3.11: the committed migrations produce exactly the Prisma schema.
describe("migrations", () => {
  it("leave zero drift between the migrated test database and prisma/schema.prisma", () => {
    const result = runPrisma([
      "migrate",
      "diff",
      "--from-config-datasource",
      "--to-schema",
      "prisma/schema.prisma",
      "--exit-code",
    ]);
    expect(result.status, result.output).toBe(0);
  });
});

// Req 3.12, 3.13: the seed fills an empty migrated database and a second run adds no rows.
describe("seed", () => {
  beforeAll(async () => {
    await truncateAll(prisma);
  });

  it("creates the seeded rows once and gives identical row counts on a second run", async () => {
    const first = runSeed();
    expect(first.status, first.output).toBe(0);
    const afterFirst = await rowCounts();
    expect(afterFirst).toMatchObject({ users: 3, projects: 1, memberships: 3, pages: 1 });
    expect(afterFirst.feedback).toBeGreaterThanOrEqual(3);
    const statuses = await prisma.feedback.findMany({
      distinct: ["status"],
      select: { status: true },
    });
    expect(statuses.length).toBeGreaterThanOrEqual(2);

    const second = runSeed();
    expect(second.status, second.output).toBe(0);
    expect(await rowCounts()).toEqual(afterFirst);
  });
});
