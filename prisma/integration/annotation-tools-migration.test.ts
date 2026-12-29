// Database tests for the annotation_tools migration (annotation-tools Req 5.6, 11.1, 16.13,
// 20.1). Runs only through `pnpm test:db`, against TEST_DATABASE_URL migrated by global-setup.ts.
//
// The upgrade test replays the committed migrations inside one transaction on a scratch schema
// of the test database, so it starts from the real mvp schema. The transaction is always rolled
// back, so the scratch schema never persists. Zero drift between all migrations and
// prisma/schema.prisma is checked by the `migrate diff --exit-code` test in
// schema-integrity.test.ts, which now covers the annotation_tools migration as well.
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import { CATEGORIES, STATUSES } from "@pinpoint/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Prisma, PrismaClient } from "../../apps/web/src/generated/prisma/client";
import { createTestClient, requireTestDatabaseUrl, TABLES, truncateAll } from "./test-database";

const MIGRATIONS_DIR = path.resolve(import.meta.dirname, "../migrations");
const ANNOTATION_MIGRATION = "20261227000000_annotation_tools";
const NEW_COLUMNS = ["area", "groupItems", "markupVersion", "markupEditedAt"] as const;
const NEW_CONSTRAINTS = [
  "Feedback_area_version_check",
  "Feedback_groupItems_version_check",
  "Feedback_markupVersion_positive_check",
] as const;

const [OPEN, IN_PROGRESS, RESOLVED] = STATUSES;

let prisma: PrismaClient;

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

/** Splits a migration file into statements. Comment lines are dropped first. */
function migrationStatements(name: string): string[] {
  const sql = readFileSync(path.join(MIGRATIONS_DIR, name, "migration.sql"), "utf8");
  return sql
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*(?:\n|$)/)
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);
}

/** Every committed migration that precedes annotation_tools, in apply order: the mvp schema. */
function mvpMigrations(): string[] {
  return readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name < ANNOTATION_MIGRATION)
    .map((entry) => entry.name)
    .sort();
}

type Tx = Prisma.TransactionClient;
type Row = Record<string, unknown>;

/**
 * Every row of every application table as JSON, ordered by id. Tables that a later migration
 * creates (such as feedback_improvements' `Revision`) do not exist in the scratch schema yet and
 * are skipped.
 */
async function snapshotRows(tx: Tx): Promise<Record<string, Row[]>> {
  const snapshot: Record<string, Row[]> = {};
  for (const table of TABLES) {
    const [found] = await tx.$queryRawUnsafe<{ exists: boolean }[]>(
      `SELECT to_regclass($1) IS NOT NULL AS "exists"`,
      `"${table}"`,
    );
    if (found?.exists !== true) continue;
    const rows = await tx.$queryRawUnsafe<{ row: Row }[]>(
      `SELECT to_jsonb(t) AS "row" FROM "${table}" t ORDER BY t."id"`,
    );
    snapshot[table] = rows.map((r) => r.row);
  }
  return snapshot;
}

interface ConstraintDef {
  readonly table: string;
  readonly name: string;
  readonly definition: string;
}

async function snapshotConstraints(tx: Tx, schema: string): Promise<ConstraintDef[]> {
  return tx.$queryRawUnsafe<ConstraintDef[]>(
    `SELECT c.conrelid::regclass::text AS "table", c.conname AS "name",
            pg_get_constraintdef(c.oid) AS "definition"
       FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
      WHERE n.nspname = $1 AND c.contype <> 'n'
      ORDER BY 1, 2`,
    schema,
  );
}

/** Inserts mvp rows with the mvp column set only, covering every Status and nested Anchors. */
async function seedMvpRows(tx: Tx): Promise<void> {
  const owner = randomUUID();
  const reviewer = randomUUID();
  const project = randomUUID();
  const pages = [randomUUID(), randomUUID()] as const;
  await tx.$executeRawUnsafe(
    `INSERT INTO "User" ("id", "name", "email", "emailVerified", "passwordHash", "createdAt", "updatedAt")
     VALUES ($1::uuid, 'Owner', 'owner@example.test', NULL, 'hash-1', '2026-01-02 03:04:05.678', '2026-01-03 03:04:05.678'),
            ($2::uuid, 'Reviewer ✓', 'reviewer@example.test', '2026-02-01 00:00:00.001', 'hash-2', '2026-01-04 00:00:00', '2026-01-04 00:00:00')`,
    owner,
    reviewer,
  );
  await tx.$executeRawUnsafe(
    `INSERT INTO "Project" ("id", "ownerId", "name", "baseUrl", "allowedOrigins", "createdAt", "updatedAt")
     VALUES ($1::uuid, $2::uuid, 'Demo', 'http://localhost:5173/', ARRAY['http://localhost:5173'], '2026-01-05 00:00:00', '2026-01-06 00:00:00')`,
    project,
    owner,
  );
  await tx.$executeRawUnsafe(
    `INSERT INTO "Membership" ("id", "projectId", "userId", "role")
     VALUES ($1::uuid, $3::uuid, $4::uuid, 'Owner'), ($2::uuid, $3::uuid, $5::uuid, 'Reviewer')`,
    randomUUID(),
    randomUUID(),
    project,
    owner,
    reviewer,
  );
  await tx.$executeRawUnsafe(
    `INSERT INTO "Page" ("id", "projectId", "canonicalUrl", "title")
     VALUES ($1::uuid, $3::uuid, 'http://localhost:5173/', 'Home'), ($2::uuid, $3::uuid, 'http://localhost:5173/about', NULL)`,
    pages[0],
    pages[1],
    project,
  );
  const anchors = [
    { version: 1, reviewId: "hero", rect: { x: 0.25, y: 0.5, width: 0.125, height: 1 } },
    { version: 1, selector: "main > section:nth-of-type(2)", text: 'Ünïcode ✓ "quoted"' },
    {
      version: 1,
      path: [
        { tag: "div", index: 0 },
        { tag: "p", index: 3 },
      ],
      extra: null,
    },
    { version: 2, future: { nested: [1, 2.5, -0.001] } },
  ];
  const feedback = [
    { status: OPEN, resolvedAt: null, page: pages[0], author: owner },
    { status: IN_PROGRESS, resolvedAt: null, page: pages[0], author: reviewer },
    { status: RESOLVED, resolvedAt: "2026-03-01 12:00:00.123", page: pages[1], author: owner },
    { status: OPEN, resolvedAt: null, page: pages[1], author: reviewer },
  ];
  const feedbackIds: string[] = [];
  for (const [index, item] of feedback.entries()) {
    const id = randomUUID();
    feedbackIds.push(id);
    await tx.$executeRawUnsafe(
      `INSERT INTO "Feedback" ("id", "pageId", "authorId", "title", "body", "category", "status",
                               "anchor", "resolvedAt", "createdAt", "updatedAt")
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6::"Category", $7::"Status", $8::jsonb,
               $9::timestamp(3), $10::timestamp(3), $11::timestamp(3))`,
      id,
      item.page,
      item.author,
      `Title ${index}`,
      `Body ${index}\nwith a second line`,
      CATEGORIES[index % CATEGORIES.length],
      item.status,
      JSON.stringify(anchors[index]),
      item.resolvedAt,
      `2026-02-0${index + 1} 10:00:00.00${index}`,
      `2026-02-1${index + 1} 10:00:00.00${index}`,
    );
  }
  await tx.$executeRawUnsafe(
    `INSERT INTO "Reply" ("id", "feedbackId", "authorId", "body") VALUES ($1::uuid, $2::uuid, $3::uuid, 'Reply')`,
    randomUUID(),
    feedbackIds[0],
    reviewer,
  );
  await tx.$executeRawUnsafe(
    `INSERT INTO "Invite" ("id", "projectId", "invitedEmail", "role", "tokenHash", "expiresAt")
     VALUES ($1::uuid, $2::uuid, 'invitee@example.test', 'Member', $3, '2026-04-01 00:00:00')`,
    randomUUID(),
    project,
    "d".repeat(64),
  );
}

class Rollback extends Error {}

interface UpgradeResult {
  readonly before: Record<string, Row[]>;
  readonly after: Record<string, Row[]>;
  readonly constraintsBefore: ConstraintDef[];
  readonly constraintsAfter: ConstraintDef[];
  readonly mvpInsertAfter: Row;
}

/** Applies the mvp migrations, seeds mvp rows, applies annotation_tools, then rolls back. */
async function runUpgrade(): Promise<UpgradeResult> {
  const schema = `annotation_upgrade_${randomUUID().replaceAll("-", "")}`;
  let result: UpgradeResult | undefined;
  try {
    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
        await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${schema}"`);
        for (const migration of mvpMigrations()) {
          for (const statement of migrationStatements(migration)) {
            await tx.$executeRawUnsafe(statement);
          }
        }
        await seedMvpRows(tx);
        const before = await snapshotRows(tx);
        const constraintsBefore = await snapshotConstraints(tx, schema);

        for (const statement of migrationStatements(ANNOTATION_MIGRATION)) {
          await tx.$executeRawUnsafe(statement);
        }
        const after = await snapshotRows(tx);
        const constraintsAfter = await snapshotConstraints(tx, schema);

        // An insert by the running mvp code (mvp columns only) after the migration.
        const first = before.Feedback?.[0] as Row;
        const mvpInsert = randomUUID();
        await tx.$executeRawUnsafe(
          `INSERT INTO "Feedback" ("id", "pageId", "authorId", "title", "body", "category", "anchor")
           VALUES ($1::uuid, $2::uuid, $3::uuid, 'Later', 'Body', $4::"Category", '{"version": 1}'::jsonb)`,
          mvpInsert,
          first.pageId,
          first.authorId,
          CATEGORIES[0],
        );
        const [inserted] = await tx.$queryRawUnsafe<{ row: Row }[]>(
          `SELECT to_jsonb(f) AS "row" FROM "Feedback" f WHERE f."id" = $1::uuid`,
          mvpInsert,
        );
        result = {
          before,
          after,
          constraintsBefore,
          constraintsAfter,
          mvpInsertAfter: inserted?.row ?? {},
        };
        throw new Rollback();
      },
      { maxWait: 30_000, timeout: 110_000 },
    );
  } catch (error) {
    if (!(error instanceof Rollback)) throw error;
  }
  if (!result) throw new Error("The upgrade transaction produced no result.");
  return result;
}

function withoutNewColumns(row: Row): Row {
  return Object.fromEntries(
    Object.entries(row).filter(([key]) => !(NEW_COLUMNS as readonly string[]).includes(key)),
  );
}

describe("annotation_tools migration on a database with mvp rows", () => {
  let upgrade: UpgradeResult;

  beforeAll(async () => {
    upgrade = await runUpgrade();
  });

  it("starts from the mvp schema with seeded rows", () => {
    const feedback = upgrade.before.Feedback ?? [];
    expect(feedback).toHaveLength(4);
    for (const row of feedback) {
      for (const column of NEW_COLUMNS) expect(row, column).not.toHaveProperty(column);
    }
  });

  // Req 5.6, 11.1, 16.13, 20.1: no existing field changes; only the new columns appear.
  it("leaves every existing column unchanged and sets the new columns to their defaults", () => {
    const { before, after } = upgrade;
    for (const table of TABLES) {
      if (table === "Feedback") continue;
      expect(after[table], table).toEqual(before[table]);
    }
    const beforeFeedback = before.Feedback ?? [];
    const afterFeedback = after.Feedback ?? [];
    expect(afterFeedback).toHaveLength(beforeFeedback.length);
    afterFeedback.forEach((row, index) => {
      expect(withoutNewColumns(row)).toEqual(beforeFeedback[index]);
      expect(row).toMatchObject({
        area: null,
        groupItems: null,
        markupVersion: 1,
        markupEditedAt: null,
      });
    });
  });

  // Req 5.6: the Anchor CHECK and every other existing constraint are untouched.
  it("adds exactly the three new CHECK constraints and keeps every existing one", () => {
    const { constraintsBefore, constraintsAfter } = upgrade;
    const added = constraintsAfter.filter(
      (c) => !constraintsBefore.some((b) => b.table === c.table && b.name === c.name),
    );
    expect(added.map((c) => c.name).sort()).toEqual([...NEW_CONSTRAINTS].sort());
    expect(constraintsAfter.filter((c) => !added.includes(c))).toEqual(constraintsBefore);
    expect(constraintsBefore.map((c) => c.name)).toContain("Feedback_anchor_version_check");
  });

  // The migration deploys before the new code: an mvp insert gets the defaults.
  it("gives an mvp-style insert after the migration the new column defaults", () => {
    expect(upgrade.mvpInsertAfter).toMatchObject({
      area: null,
      groupItems: null,
      markupVersion: 1,
      markupEditedAt: null,
      status: OPEN,
    });
  });
});

interface Fixture {
  readonly pageId: string;
  readonly authorId: string;
  readonly feedbackId: string;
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
  const feedback = await prisma.feedback.create({
    data: {
      pageId: page.id,
      authorId: user.id,
      title: "T",
      body: "B",
      category: "BUG",
      anchor: { version: 1 },
      // Required by feedback-improvements (stable Pin number, Req 13.8).
      pinNumber: 1,
    },
  });
  return { pageId: page.id, authorId: user.id, feedbackId: feedback.id };
}

/**
 * Awaits a write that must fail and returns its message plus Prisma error metadata, or
 * "accepted" when the write succeeded.
 */
async function rejectionText(write: Promise<unknown>): Promise<string> {
  try {
    await write;
  } catch (error) {
    const meta =
      error instanceof Prisma.PrismaClientKnownRequestError ? JSON.stringify(error.meta) : "";
    return `${error instanceof Error ? error.message : String(error)} ${meta}`;
  }
  return "accepted";
}

describe("annotation_tools CHECK constraints", () => {
  let fx: Fixture;

  beforeEach(async () => {
    await truncateAll(prisma);
    fx = await createFixture();
  });

  it("rejects a non-object area, or one without a numeric version, and keeps the row", async () => {
    const invalid: Prisma.InputJsonValue[] = ["area", 5, true, [1, 2], {}, { version: "1" }];
    for (const area of [...invalid, Prisma.JsonNull]) {
      const text = await rejectionText(
        prisma.feedback.update({ where: { id: fx.feedbackId }, data: { area } }),
      );
      expect(text, JSON.stringify(area)).toContain("Feedback_area_version_check");
    }
    const createText = await rejectionText(
      prisma.feedback.create({
        data: {
          pageId: fx.pageId,
          authorId: fx.authorId,
          title: "T",
          body: "B",
          category: "BUG",
          anchor: { version: 1 },
          // A free Pin number, so only the Area CHECK can reject the row.
          pinNumber: 2,
          area: [1],
        },
      }),
    );
    expect(createText).toContain("Feedback_area_version_check");
    for (const groupItems of [[1], {}]) {
      const groupText = await rejectionText(
        prisma.feedback.update({ where: { id: fx.feedbackId }, data: { groupItems } }),
      );
      expect(groupText, JSON.stringify(groupItems)).toContain("Feedback_groupItems_version_check");
    }

    const row = await prisma.feedback.findUniqueOrThrow({ where: { id: fx.feedbackId } });
    expect(row).toMatchObject({ area: null, groupItems: null, markupVersion: 1 });
    expect(await prisma.feedback.count()).toBe(1);

    // An object with a numeric version is accepted.
    await expect(
      prisma.feedback.update({
        where: { id: fx.feedbackId },
        data: { area: { version: 1 }, groupItems: { version: 1, items: [] } },
      }),
    ).resolves.toMatchObject({ area: { version: 1 } });
  });

  it("rejects a markupVersion of 0 or below and keeps the row", async () => {
    for (const markupVersion of [0, -1]) {
      const text = await rejectionText(
        prisma.feedback.update({ where: { id: fx.feedbackId }, data: { markupVersion } }),
      );
      expect(text, String(markupVersion)).toContain("Feedback_markupVersion_positive_check");
    }
    const createText = await rejectionText(
      prisma.feedback.create({
        data: {
          pageId: fx.pageId,
          authorId: fx.authorId,
          title: "T",
          body: "B",
          category: "BUG",
          anchor: { version: 1 },
          // A free Pin number, so only the Markup_Version CHECK can reject the row.
          pinNumber: 3,
          markupVersion: 0,
        },
      }),
    );
    expect(createText).toContain("Feedback_markupVersion_positive_check");
    const row = await prisma.feedback.findUniqueOrThrow({ where: { id: fx.feedbackId } });
    expect(row.markupVersion).toBe(1);
    expect(await prisma.feedback.count()).toBe(1);
  });
});

// Design research note: `{ increment: 1 }` must compile to one atomic UPDATE, with no read
// before it, so the version check in the WHERE and the increment happen in one statement.
describe("Prisma SQL for markupVersion: { increment: 1 }", () => {
  let logged: PrismaClient<"query">;
  const queries: string[] = [];

  beforeAll(() => {
    logged = new PrismaClient({
      adapter: new PrismaPg({ connectionString: requireTestDatabaseUrl() }),
      log: [{ emit: "event", level: "query" }],
    });
    logged.$on("query", (event) => {
      queries.push(event.query);
    });
  });

  afterAll(async () => {
    await logged.$disconnect();
  });

  beforeEach(async () => {
    await truncateAll(prisma);
  });

  function feedbackStatements(): string[] {
    return queries.filter((q) => q.includes('"Feedback"'));
  }

  it("updateMany with a version condition runs one UPDATE that adds 1 in SQL", async () => {
    const fx = await createFixture();
    queries.length = 0;
    const applied = await logged.feedback.updateMany({
      where: { id: fx.feedbackId, markupVersion: 1 },
      data: { markupVersion: { increment: 1 } },
    });
    const statements = feedbackStatements();
    console.info(`[increment SQL] updateMany:\n${statements.join("\n")}`);

    expect(applied.count).toBe(1);
    expect(statements).toHaveLength(1);
    const [update] = statements as [string];
    expect(update).toMatch(/^UPDATE\s/);
    expect(update).toMatch(
      /SET\s+"markupVersion"\s*=\s*\(?\s*("[^"]+"\.)*"markupVersion"\s*\+\s*\$\d+/,
    );
    expect(update).toMatch(/WHERE[\s\S]*"markupVersion"\s*=\s*\$\d+/);

    // A stale expected version updates nothing.
    const stale = await logged.feedback.updateMany({
      where: { id: fx.feedbackId, markupVersion: 1 },
      data: { markupVersion: { increment: 1 } },
    });
    expect(stale.count).toBe(0);
    const row = await prisma.feedback.findUniqueOrThrow({ where: { id: fx.feedbackId } });
    expect(row.markupVersion).toBe(2);
  });

  it("update with a version condition also increments inside the UPDATE statement", async () => {
    const fx = await createFixture();
    queries.length = 0;
    const row = await logged.feedback.update({
      where: { id: fx.feedbackId, markupVersion: 1 },
      data: { markupVersion: { increment: 1 } },
    });
    const statements = feedbackStatements();
    console.info(`[increment SQL] update:\n${statements.join("\n")}`);

    expect(row.markupVersion).toBe(2);
    const updates = statements.filter((q) => /^UPDATE\s/.test(q));
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatch(
      /SET\s+"markupVersion"\s*=\s*\(?\s*("[^"]+"\.)*"markupVersion"\s*\+\s*\$\d+/,
    );
    expect(updates[0]).toMatch(/WHERE[\s\S]*"markupVersion"\s*=\s*\$\d+/);
  });
});
