// Database integration tests for the Feedback creation transaction (Req 2.3, 2.5, 5.6, 12.1,
// 13.8): Priority and Environment_Snapshot are stored, Revision 1 is written with the Feedback,
// and Pin numbers are assigned per Page under the Page row lock. Runs only through `pnpm test:db`.
import type { EnvironmentSnapshot } from "@pinpoint/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type { AuthUser } from "@/server/auth-core";
import { fixedDb } from "@/server/db-source";
import { createFeedback, createPrismaFeedbackRepo } from "@/server/services/feedback";
import type { FeedbackRepo } from "@/server/services/feedback";
import { ANCHOR, SITE, createUser, openTestDatabase, truncateAll } from "./support";

let prisma: PrismaClient;
let repo: FeedbackRepo;
let author: AuthUser;
let projectId: string;

const environment: EnvironmentSnapshot = {
  version: 1,
  browserName: "Firefox",
  browserVersion: "128.0",
  osName: "Linux",
  osVersion: null,
  userAgent: "Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0",
  viewportWidth: 1440,
  viewportHeight: 900,
  screenWidth: 2560,
  screenHeight: 1440,
  devicePixelRatio: 2,
  scrollX: 0,
  scrollY: 1200,
  language: "de-DE",
  timeZone: "Europe/Berlin",
  colorScheme: "light",
  touchSupport: false,
};

const input = (title: string, path = "/pricing") => ({
  pageUrl: `${SITE}${path}`,
  title,
  body: "The label is cut off.",
  category: "Bug" as const,
  priority: "Urgent" as const,
  anchor: ANCHOR,
});

beforeAll(() => {
  ({ prisma } = openTestDatabase());
  repo = createPrismaFeedbackRepo(fixedDb(prisma));
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await truncateAll(prisma);
  author = await createUser(prisma, "Ada Author");
  const project = await prisma.project.create({
    data: { ownerId: author.id, name: "Site", baseUrl: `${SITE}/`, allowedOrigins: [] },
    select: { id: true },
  });
  projectId = project.id;
});

describe("createFeedback on the database", () => {
  it("stores Priority and the Environment_Snapshot and writes Revision 1 in the same transaction", async () => {
    const dto = await createFeedback(
      repo,
      { userId: author.id, role: "Member", projectId },
      { ...input("Clipped"), environment },
    );
    expect(dto).toMatchObject({
      priority: "Urgent",
      environment,
      pinNumber: 1,
      contentVersion: 1,
      editedAt: null,
    });
    const stored = await prisma.feedback.findUniqueOrThrow({ where: { id: dto.id } });
    expect(stored.priority).toBe("URGENT");
    expect(stored.environment).toEqual(environment);
    const revisions = await prisma.revision.findMany({ where: { feedbackId: dto.id } });
    expect(revisions).toEqual([
      expect.objectContaining({
        version: 1,
        title: "Clipped",
        body: "The label is cut off.",
        category: "BUG",
        editorId: author.id,
        replyId: null,
      }),
    ]);
  });

  it("stores no Environment_Snapshot when the field is absent", async () => {
    const dto = await createFeedback(
      repo,
      { userId: author.id, role: "Member", projectId },
      input("Plain"),
    );
    expect(dto.environment).toBeNull();
    const stored = await prisma.feedback.findUniqueOrThrow({ where: { id: dto.id } });
    expect(stored.environment).toBeNull();
  });

  it("gives concurrent creates on one Page the Pin numbers 1 to N, numbered per Page", async () => {
    const actor = { userId: author.id, role: "Member" as const, projectId };
    // The first create makes the Page; the rest race for the Page row lock.
    await createFeedback(repo, actor, input("first"));
    const raced = await Promise.all(
      Array.from({ length: 8 }, (_, i) => createFeedback(repo, actor, input(`raced ${i}`))),
    );
    const other = await createFeedback(repo, actor, input("elsewhere", "/other"));
    expect(raced.map((f) => f.pinNumber).sort((a, b) => a - b)).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
    expect(other.pinNumber).toBe(1);
    expect(await prisma.revision.count()).toBe(10);
  });
});
