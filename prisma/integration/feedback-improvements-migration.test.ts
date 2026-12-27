// Database integration tests for the feedback_improvements migration (Req 5.2, 12.2, 12.10,
// 13.8): its backfills on pre-existing rows, the Revision CHECK constraints and immutability
// trigger, the deletedAt/deletedById pairing, and Pin number uniqueness per Page.
// Runs only through `pnpm test:db`, against TEST_DATABASE_URL migrated by global-setup.ts.
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Prisma } from "../../apps/web/src/generated/prisma/client";
import type { PrismaClient } from "../../apps/web/src/generated/prisma/client";
import { createTestClient, truncateAll } from "./test-database";

const MIGRATIONS = path.resolve(import.meta.dirname, "../migrations");
const INIT = "20261226000000_init";
const FEEDBACK_IMPROVEMENTS = "20261227000000_feedback_improvements";
const ANCHOR = { version: 1 } as const;

let prisma: PrismaClient;

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

/**
 * Splits a migration file into single statements: drops whole-line `--` comments (some contain
 * semicolons), then splits on `;` outside `$$` function bodies.
 */
function migrationStatements(name: string): string[] {
  const sql = readFileSync(path.join(MIGRATIONS, name, "migration.sql"), "utf8")
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
  const statements: string[] = [];
  let current = "";
  let inBody = false;
  for (let i = 0; i < sql.length; i += 1) {
    if (sql.startsWith("$$", i)) {
      inBody = !inBody;
      current += "$$";
      i += 1;
    } else if (sql[i] === ";" && !inBody) {
      if (current.trim() !== "") statements.push(current.trim());
      current = "";
    } else {
      current += sql[i];
    }
  }
  if (current.trim() !== "") statements.push(current.trim());
  return statements;
}

/** Awaits a write that must fail and returns the Prisma error code plus searchable text. */
async function rejection(
  write: Promise<unknown>,
): Promise<{ code: string | undefined; text: string }> {
  try {
    await write;
  } catch (error) {
    const known = error instanceof Prisma.PrismaClientKnownRequestError ? error : undefined;
    const message = error instanceof Error ? error.message : String(error);
    return { code: known?.code, text: `${message} ${known ? JSON.stringify(known.meta) : ""}` };
  }
  throw new Error("Expected the write to be rejected, but it succeeded.");
}

/** Fixed ids, so the backfill's id tie-break has a known answer. */
const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;

// Req 5.2, 12.2, 13.8: run the migration against rows that existed before it. The init
// migration, the old-shape rows and the new migration all go into a scratch schema inside one
// transaction, which is then rolled back, so the shared test schema is never touched.
describe("feedback_improvements migration on existing rows", () => {
  interface FeedbackRow {
    id: string;
    pageId: string;
    authorId: string;
    title: string;
    body: string;
    category: string;
    createdAt: Date;
    priority: string;
    pinNumber: number;
    contentVersion: number;
    editedAt: Date | null;
    deletedAt: Date | null;
    deletedById: string | null;
  }
  interface ReplyRow {
    id: string;
    authorId: string;
    body: string;
    createdAt: Date;
    contentVersion: number;
    deletedAt: Date | null;
  }
  interface RevisionRow {
    feedbackId: string | null;
    replyId: string | null;
    version: number;
    title: string | null;
    body: string;
    category: string | null;
    editorId: string;
    savedAt: Date;
  }
  class Rollback extends Error {
    constructor(
      readonly result: { feedback: FeedbackRow[]; replies: ReplyRow[]; revisions: RevisionRow[] },
    ) {
      super("rollback");
    }
  }

  const t = (iso: string) => new Date(`2026-06-01T${iso}.000Z`);
  const [ownerId, memberId, projectId, pageA, pageB] = [id(1), id(2), id(3), id(4), id(5)];
  // Inserted out of creation order. Page A order: fb (09:00), then fc and fa tie at 10:00 and
  // the smaller id (fc) goes first.
  const oldFeedback = [
    { id: id(103), pageId: pageA, authorId: ownerId, createdAt: t("10:00:00"), category: "Bug" },
    {
      id: id(109),
      pageId: pageA,
      authorId: memberId,
      createdAt: t("09:00:00"),
      category: "Design",
    },
    {
      id: id(101),
      pageId: pageA,
      authorId: ownerId,
      createdAt: t("10:00:00"),
      category: "Content",
    },
    { id: id(110), pageId: pageB, authorId: memberId, createdAt: t("08:00:00"), category: "Other" },
  ];
  const expectedPins: Record<string, number> = {
    [id(109)]: 1,
    [id(101)]: 2,
    [id(103)]: 3,
    [id(110)]: 1,
  };
  const oldReplies = [
    { id: id(201), feedbackId: id(103), authorId: memberId, createdAt: t("11:00:00") },
    { id: id(202), feedbackId: id(103), authorId: ownerId, createdAt: t("12:00:00") },
  ];

  let feedback: FeedbackRow[];
  let replies: ReplyRow[];
  let revisions: RevisionRow[];

  beforeAll(async () => {
    const schema = `migration_test_${randomUUID().replace(/-/g, "")}`;
    try {
      await prisma.$transaction(
        async (tx) => {
          await tx.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
          await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${schema}"`);
          for (const statement of migrationStatements(INIT)) await tx.$executeRawUnsafe(statement);

          for (const [userId, name] of [
            [ownerId, "Owner"],
            [memberId, "Member"],
          ] as const) {
            await tx.$executeRawUnsafe(
              `INSERT INTO "User" ("id", "name", "email", "passwordHash", "updatedAt")
               VALUES ($1::uuid, $2, $3, 'x', now())`,
              userId,
              name,
              `${name.toLowerCase()}@example.test`,
            );
          }
          await tx.$executeRawUnsafe(
            `INSERT INTO "Project" ("id", "ownerId", "name", "baseUrl", "allowedOrigins", "updatedAt")
             VALUES ($1::uuid, $2::uuid, 'P', 'http://localhost:5173/', '{}', now())`,
            projectId,
            ownerId,
          );
          for (const [pageId, url] of [
            [pageA, "http://localhost:5173/"],
            [pageB, "http://localhost:5173/about"],
          ] as const) {
            await tx.$executeRawUnsafe(
              `INSERT INTO "Page" ("id", "projectId", "canonicalUrl", "updatedAt")
               VALUES ($1::uuid, $2::uuid, $3, now())`,
              pageId,
              projectId,
              url,
            );
          }
          for (const [i, f] of oldFeedback.entries()) {
            await tx.$executeRawUnsafe(
              `INSERT INTO "Feedback" ("id", "pageId", "authorId", "title", "body", "category",
                 "status", "anchor", "resolvedAt", "createdAt", "updatedAt")
               VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6::"Category", $7::"Status",
                 '{"version":1}'::jsonb, $8, $9, $9)`,
              f.id,
              f.pageId,
              f.authorId,
              `Title ${i}`,
              `Body ${i}`,
              f.category,
              i === 0 ? "Resolved" : "Open",
              i === 0 ? f.createdAt : null,
              f.createdAt,
            );
          }
          for (const [i, r] of oldReplies.entries()) {
            await tx.$executeRawUnsafe(
              `INSERT INTO "Reply" ("id", "feedbackId", "authorId", "body", "createdAt", "updatedAt")
               VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $5)`,
              r.id,
              r.feedbackId,
              r.authorId,
              `Reply ${i}`,
              r.createdAt,
            );
          }

          for (const statement of migrationStatements(FEEDBACK_IMPROVEMENTS)) {
            await tx.$executeRawUnsafe(statement);
          }

          const result = {
            feedback: await tx.$queryRawUnsafe<FeedbackRow[]>(
              `SELECT "id"::text, "pageId"::text, "authorId"::text, "title", "body",
                 "category"::text, "createdAt", "priority"::text, "pinNumber", "contentVersion",
                 "editedAt", "deletedAt", "deletedById"::text
               FROM "Feedback"`,
            ),
            replies: await tx.$queryRawUnsafe<ReplyRow[]>(
              `SELECT "id"::text, "authorId"::text, "body", "createdAt", "contentVersion",
                 "deletedAt"
               FROM "Reply"`,
            ),
            revisions: await tx.$queryRawUnsafe<RevisionRow[]>(
              `SELECT "feedbackId"::text, "replyId"::text, "version", "title", "body",
                 "category"::text, "editorId"::text, "savedAt"
               FROM "Revision"`,
            ),
          };
          throw new Rollback(result);
        },
        { timeout: 60_000, maxWait: 30_000 },
      );
    } catch (error) {
      if (!(error instanceof Rollback)) throw error;
      ({ feedback, replies, revisions } = error.result);
    }
    const leftover = await prisma.$queryRawUnsafe<unknown[]>(
      `SELECT 1 FROM information_schema.schemata WHERE schema_name = $1`,
      schema,
    );
    expect(leftover).toHaveLength(0);
  });

  it("gives every existing Feedback Priority None and leaves it unedited and not deleted", () => {
    expect(feedback).toHaveLength(oldFeedback.length);
    for (const row of feedback) {
      expect(row).toMatchObject({
        priority: "None",
        contentVersion: 1,
        editedAt: null,
        deletedAt: null,
        deletedById: null,
      });
    }
    for (const row of replies) expect(row).toMatchObject({ contentVersion: 1, deletedAt: null });
  });

  it("numbers Pins per Page by creation time with the id as tie-breaker", () => {
    expect(Object.fromEntries(feedback.map((row) => [row.id, row.pinNumber]))).toEqual(
      expectedPins,
    );
  });

  it("creates Revision 1 for every Feedback and Reply from its content, author and creation time", () => {
    expect(revisions).toHaveLength(feedback.length + replies.length);
    for (const f of feedback) {
      const own = revisions.filter((r) => r.feedbackId === f.id);
      expect(own).toHaveLength(1);
      expect(own[0]).toEqual({
        feedbackId: f.id,
        replyId: null,
        version: 1,
        title: f.title,
        body: f.body,
        category: f.category,
        editorId: f.authorId,
        savedAt: f.createdAt,
      });
    }
    for (const r of replies) {
      const own = revisions.filter((rev) => rev.replyId === r.id);
      expect(own).toHaveLength(1);
      expect(own[0]).toEqual({
        feedbackId: null,
        replyId: r.id,
        version: 1,
        title: null,
        body: r.body,
        category: null,
        editorId: r.authorId,
        savedAt: r.createdAt,
      });
    }
  });
});

interface Fixture {
  readonly userId: string;
  readonly pageId: string;
  readonly otherPageId: string;
  readonly feedbackId: string;
  readonly replyId: string;
}

async function createFixture(): Promise<Fixture> {
  const user = await prisma.user.create({
    data: { name: "Owner", email: `owner-${randomUUID()}@example.test`, passwordHash: "x" },
  });
  const project = await prisma.project.create({
    data: { ownerId: user.id, name: "P", baseUrl: "http://localhost:5173/", allowedOrigins: [] },
  });
  const page = await prisma.page.create({
    data: { projectId: project.id, canonicalUrl: "http://localhost:5173/" },
  });
  const otherPage = await prisma.page.create({
    data: { projectId: project.id, canonicalUrl: "http://localhost:5173/about" },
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
  const reply = await prisma.reply.create({
    data: { feedbackId: feedback.id, authorId: user.id, body: "R" },
  });
  return {
    userId: user.id,
    pageId: page.id,
    otherPageId: otherPage.id,
    feedbackId: feedback.id,
    replyId: reply.id,
  };
}

describe("Revision constraints", () => {
  let fx: Fixture;

  beforeEach(async () => {
    await truncateAll(prisma);
    fx = await createFixture();
  });

  it("accepts well-formed Feedback and Reply Revisions", async () => {
    await expect(
      prisma.revision.create({
        data: {
          feedbackId: fx.feedbackId,
          version: 1,
          title: "T",
          body: "B",
          category: "BUG",
          editorId: fx.userId,
        },
      }),
    ).resolves.toMatchObject({ version: 1 });
    await expect(
      prisma.revision.create({
        data: { replyId: fx.replyId, version: 1, body: "R", editorId: fx.userId },
      }),
    ).resolves.toMatchObject({ version: 1 });
  });

  it("rejects a Revision with both parents or with neither", async () => {
    const both = await rejection(
      prisma.revision.create({
        data: {
          feedbackId: fx.feedbackId,
          replyId: fx.replyId,
          version: 1,
          title: "T",
          body: "B",
          category: "BUG",
          editorId: fx.userId,
        },
      }),
    );
    const neither = await rejection(
      prisma.revision.create({ data: { version: 1, body: "B", editorId: fx.userId } }),
    );
    for (const { text } of [both, neither]) expect(text).toContain("Revision_one_parent_check");
    expect(await prisma.revision.count()).toBe(0);
  });

  it("rejects a Revision whose content does not match its parent kind", async () => {
    const feedbackParent = { feedbackId: fx.feedbackId, body: "B", editorId: fx.userId };
    const replyParent = { replyId: fx.replyId, body: "R", editorId: fx.userId };
    const writes = [
      prisma.revision.create({ data: { ...feedbackParent, version: 1, category: "BUG" } }),
      prisma.revision.create({ data: { ...feedbackParent, version: 2, title: "T" } }),
      prisma.revision.create({ data: { ...replyParent, version: 1, title: "T" } }),
      prisma.revision.create({ data: { ...replyParent, version: 2, category: "BUG" } }),
    ];
    for (const write of writes) {
      expect((await rejection(write)).text).toContain("Revision_content_shape_check");
    }
    expect(await prisma.revision.count()).toBe(0);
  });

  it("rejects a Revision version below 1", async () => {
    for (const version of [0, -1]) {
      const { text } = await rejection(
        prisma.revision.create({
          data: { replyId: fx.replyId, version, body: "R", editorId: fx.userId },
        }),
      );
      expect(text).toContain("Revision_version_positive_check");
    }
    expect(await prisma.revision.count()).toBe(0);
  });

  // Req 12.10: a Revision cannot be changed or deleted, except by its parent's cascade.
  it("rejects every update and direct delete of a Revision and keeps it unchanged", async () => {
    const revision = await prisma.revision.create({
      data: {
        feedbackId: fx.feedbackId,
        version: 1,
        title: "T",
        body: "B",
        category: "BUG",
        editorId: fx.userId,
      },
    });
    const attempts = [
      prisma.revision.update({ where: { id: revision.id }, data: { body: "Changed" } }),
      prisma.revision.updateMany({ data: { version: 2 } }),
      prisma.$executeRawUnsafe(`UPDATE "Revision" SET "title" = 'Changed'`),
      prisma.revision.delete({ where: { id: revision.id } }),
      prisma.revision.deleteMany({}),
      prisma.$executeRawUnsafe(`DELETE FROM "Revision"`),
    ];
    for (const attempt of attempts) {
      expect((await rejection(attempt)).text).toContain("Revision_immutable");
    }
    expect(await prisma.revision.findUniqueOrThrow({ where: { id: revision.id } })).toEqual(
      revision,
    );
  });

  it("lets a Feedback delete cascade to its own and its Replies' Revisions", async () => {
    await prisma.revision.create({
      data: {
        feedbackId: fx.feedbackId,
        version: 1,
        title: "T",
        body: "B",
        category: "BUG",
        editorId: fx.userId,
      },
    });
    await prisma.revision.create({
      data: { replyId: fx.replyId, version: 1, body: "R", editorId: fx.userId },
    });
    await prisma.feedback.delete({ where: { id: fx.feedbackId } });
    expect(await prisma.reply.count()).toBe(0);
    expect(await prisma.revision.count()).toBe(0);
  });
});

describe("soft deletion and Pin number constraints", () => {
  let fx: Fixture;

  beforeEach(async () => {
    await truncateAll(prisma);
    fx = await createFixture();
  });

  it("requires deletedAt and deletedById together on Feedback and Reply", async () => {
    const writes: Array<[string, () => Promise<unknown>]> = [
      [
        "Feedback_deleted_pair_check",
        () =>
          prisma.feedback.update({ where: { id: fx.feedbackId }, data: { deletedAt: new Date() } }),
      ],
      [
        "Feedback_deleted_pair_check",
        () =>
          prisma.feedback.update({
            where: { id: fx.feedbackId },
            data: { deletedById: fx.userId },
          }),
      ],
      [
        "Reply_deleted_pair_check",
        () => prisma.reply.update({ where: { id: fx.replyId }, data: { deletedAt: new Date() } }),
      ],
      [
        "Reply_deleted_pair_check",
        () => prisma.reply.update({ where: { id: fx.replyId }, data: { deletedById: fx.userId } }),
      ],
    ];
    for (const [constraint, write] of writes) {
      expect((await rejection(write())).text, constraint).toContain(constraint);
    }
    expect(await prisma.feedback.findUniqueOrThrow({ where: { id: fx.feedbackId } })).toMatchObject(
      { deletedAt: null, deletedById: null },
    );
    expect(await prisma.reply.findUniqueOrThrow({ where: { id: fx.replyId } })).toMatchObject({
      deletedAt: null,
      deletedById: null,
    });

    const deleted = { deletedAt: new Date(), deletedById: fx.userId };
    await expect(
      prisma.feedback.update({ where: { id: fx.feedbackId }, data: deleted }),
    ).resolves.toMatchObject(deleted);
    await expect(
      prisma.reply.update({ where: { id: fx.replyId }, data: deleted }),
    ).resolves.toMatchObject(deleted);
  });

  // Req 13.8: Pin numbers are unique per Page, including Deleted_Items.
  it("rejects a duplicate pinNumber on the same Page and allows it on another Page", async () => {
    const base = {
      authorId: fx.userId,
      title: "T",
      body: "B",
      category: "BUG",
      anchor: ANCHOR,
    } as const;
    await prisma.feedback.update({
      where: { id: fx.feedbackId },
      data: { deletedAt: new Date(), deletedById: fx.userId },
    });

    const duplicate = await rejection(
      prisma.feedback.create({ data: { ...base, pageId: fx.pageId, pinNumber: 1 } }),
    );
    expect(duplicate.code).toBe("P2002");

    const second = await prisma.feedback.create({
      data: { ...base, pageId: fx.pageId, pinNumber: 2 },
    });
    const moved = await rejection(
      prisma.feedback.update({ where: { id: second.id }, data: { pinNumber: 1 } }),
    );
    expect(moved.code).toBe("P2002");
    expect((await prisma.feedback.findUniqueOrThrow({ where: { id: second.id } })).pinNumber).toBe(
      2,
    );

    await expect(
      prisma.feedback.create({ data: { ...base, pageId: fx.otherPageId, pinNumber: 1 } }),
    ).resolves.toMatchObject({ pinNumber: 1 });
    expect(await prisma.feedback.count({ where: { pageId: fx.pageId } })).toBe(2);
  });
});

// The drift check in schema-integrity.test.ts compares the migrated database with
// prisma/schema.prisma. This one confirms that database has every committed migration applied.
describe("applied migrations", () => {
  it("records every committed migration, including feedback_improvements, as finished", async () => {
    const rows = await prisma.$queryRawUnsafe<{ migration_name: string }[]>(
      `SELECT "migration_name" FROM "_prisma_migrations"
       WHERE "finished_at" IS NOT NULL AND "rolled_back_at" IS NULL
       ORDER BY "migration_name"`,
    );
    const committed = readdirSync(MIGRATIONS, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    expect(committed).toContain(FEEDBACK_IMPROVEMENTS);
    expect(rows.map((row) => row.migration_name)).toEqual(committed);
  });
});
