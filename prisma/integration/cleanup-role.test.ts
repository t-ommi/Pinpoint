// Database integration tests for the cleanup role (prisma/cleanup-role.sql). Creates the role
// on TEST_DATABASE_URL, connects as it, and runs the same cleanup that `pnpm e2e:cleanup` runs,
// so a missing grant fails here instead of in the production acceptance workflow.
// Runs only through `pnpm test:db`.
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "../../apps/web/src/generated/prisma/client";
import { runCleanup } from "../cleanup-e2e";
import { createTestClient, requireTestDatabaseUrl, truncateAll } from "./test-database";

const ROLE = "pinpoint_e2e_cleanup";
const GRANTS_FILE = path.resolve(import.meta.dirname, "../cleanup-role.sql");

let admin: PrismaClient;
let asRole: PrismaClient;

/** The statements in cleanup-role.sql, without comments. */
function grantStatements(): string[] {
  return readFileSync(GRANTS_FILE, "utf8")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement !== "");
}

async function dropRole(): Promise<void> {
  await admin.$executeRawUnsafe(`
    DO $$
    BEGIN
      IF EXISTS (SELECT FROM pg_roles WHERE rolname = '${ROLE}') THEN
        REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${ROLE};
        REVOKE ALL ON SCHEMA public FROM ${ROLE};
        DROP ROLE ${ROLE};
      END IF;
    END $$`);
}

beforeAll(async () => {
  admin = createTestClient();
  await dropRole();
  const password = randomBytes(24).toString("hex");
  await admin.$executeRawUnsafe(`CREATE ROLE ${ROLE} WITH LOGIN PASSWORD '${password}'`);
  for (const statement of grantStatements()) await admin.$executeRawUnsafe(statement);

  const url = new URL(requireTestDatabaseUrl());
  url.username = ROLE;
  url.password = password;
  asRole = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.href }) });
});

afterAll(async () => {
  await asRole?.$disconnect();
  await dropRole();
  await admin?.$disconnect();
});

beforeEach(async () => {
  await truncateAll(admin);
});

const ANCHOR = { version: 1 } as const;

function createRealUser() {
  return admin.user.create({
    data: { name: "Real owner", email: "real@example.test", passwordHash: "x" },
  });
}

/** A User in the shape e2e/support/fixtures.ts registers, which the cleanup selects. */
function createTestUser(label: string, n: number) {
  return admin.user.create({
    data: {
      name: `E2E ${label} abc123w0-${n}`,
      email: `run-${label}-abc123w0-${n}@example.com`,
      passwordHash: "x",
    },
  });
}

/** A Project owned by `ownerId` with one Page and one Feedback by `ownerId`. */
async function createProject(ownerId: string) {
  const project = await admin.project.create({
    data: { ownerId, name: "P", baseUrl: "http://localhost:5173/", allowedOrigins: [] },
  });
  await admin.membership.create({
    data: { projectId: project.id, userId: ownerId, role: "OWNER" },
  });
  const page = await admin.page.create({
    data: { projectId: project.id, canonicalUrl: "http://localhost:5173/" },
  });
  const feedback = await admin.feedback.create({
    data: {
      pageId: page.id,
      authorId: ownerId,
      title: "T",
      body: "B",
      category: "BUG",
      anchor: ANCHOR,
      pinNumber: 1,
    },
  });
  return { project, page, feedback };
}

const silent = () => undefined;

describe("cleanup as the cleanup role", () => {
  it("deletes test Users and their Projects and keeps real data", async () => {
    const real = await createRealUser();
    const realProject = await createProject(real.id);
    await admin.reply.create({
      data: { feedbackId: realProject.feedback.id, authorId: real.id, body: "R" },
    });

    const testOwner = await createTestUser("owner", 1);
    const testMember = await createTestUser("member", 2);
    const testProject = await createProject(testOwner.id);
    await admin.membership.create({
      data: { projectId: testProject.project.id, userId: testMember.id, role: "MEMBER" },
    });
    await admin.reply.create({
      data: { feedbackId: testProject.feedback.id, authorId: testMember.id, body: "R" },
    });
    await admin.invite.create({
      data: {
        projectId: testProject.project.id,
        invitedEmail: "run-invitee-abc123w0-3@example.com",
        role: "REVIEWER",
        tokenHash: randomBytes(32).toString("hex"),
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    await admin.rateLimitHit.create({ data: { userId: testOwner.id } });
    await admin.rateLimitHit.create({ data: { userId: real.id } });
    await admin.session.create({
      data: {
        sessionToken: randomUUID(),
        userId: testOwner.id,
        expires: new Date(Date.now() + 86_400_000),
      },
    });

    const dryRun = await runCleanup(asRole, { confirm: false, log: silent });
    expect(dryRun).toEqual({ users: 2, projects: 1, deleted: false });
    expect(await admin.user.count()).toBe(3);

    const result = await runCleanup(asRole, { confirm: true, log: silent });
    expect(result).toEqual({ users: 2, projects: 1, deleted: true });

    expect((await admin.user.findMany({ select: { id: true } })).map((u) => u.id)).toEqual([
      real.id,
    ]);
    expect(await admin.project.findMany({ select: { id: true } })).toEqual([
      { id: realProject.project.id },
    ]);
    expect(await admin.page.count()).toBe(1);
    expect(await admin.feedback.count()).toBe(1);
    expect(await admin.reply.count()).toBe(1);
    expect(await admin.membership.count()).toBe(1);
    expect(await admin.invite.count()).toBe(0);
    expect(await admin.session.count()).toBe(0);
    expect(await admin.rateLimitHit.findMany({ select: { userId: true } })).toEqual([
      { userId: real.id },
    ]);
  });

  it("stops without deleting when a test User wrote Feedback in a real User's Project", async () => {
    const real = await createRealUser();
    const realProject = await createProject(real.id);
    const testUser = await createTestUser("reviewer", 1);
    await admin.feedback.create({
      data: {
        pageId: realProject.page.id,
        authorId: testUser.id,
        title: "T",
        body: "B",
        category: "BUG",
        anchor: ANCHOR,
        pinNumber: 2,
      },
    });

    await expect(runCleanup(asRole, { confirm: true, log: silent })).rejects.toThrow(/^Stopped/);
    expect(await admin.user.count()).toBe(2);
    expect(await admin.feedback.count()).toBe(2);
  });

  it("cannot read secrets or Feedback text, or write anything", async () => {
    const real = await createRealUser();
    await createProject(real.id);
    const denied = /permission denied/i;

    await expect(asRole.$queryRawUnsafe(`SELECT "passwordHash" FROM "User"`)).rejects.toThrow(
      denied,
    );
    await expect(asRole.$queryRawUnsafe(`SELECT "body" FROM "Feedback"`)).rejects.toThrow(denied);
    await expect(asRole.$queryRawUnsafe(`SELECT "sessionToken" FROM "Session"`)).rejects.toThrow(
      denied,
    );
    await expect(asRole.$executeRawUnsafe(`UPDATE "Project" SET "name" = 'x'`)).rejects.toThrow(
      denied,
    );
    await expect(asRole.$executeRawUnsafe(`DELETE FROM "Feedback"`)).rejects.toThrow(denied);
    await expect(
      asRole.$executeRawUnsafe(
        `INSERT INTO "RateLimitHit" ("id", "userId") VALUES (gen_random_uuid(), gen_random_uuid())`,
      ),
    ).rejects.toThrow(denied);
    await expect(asRole.$executeRawUnsafe(`CREATE TABLE "x" ("id" int)`)).rejects.toThrow(denied);
  });
});
