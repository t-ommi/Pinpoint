// Database integration test for the Deleted_View list (Req 15.1, 15.8): the `UNION ALL` query,
// its `(deletedAt desc, id desc)` order and cursor, Project scoping and the grouping of Replies.
// Runs only through `pnpm test:db`.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type { AuthUser } from "@/server/auth-core";
import { fixedDb } from "@/server/db-source";
import { DELETED_PAGE_SIZE, createPrismaDeletedRepo, listDeleted } from "@/server/services/deleted";
import type { DeletedRepo } from "@/server/services/deleted";
import { createFeedback, createPrismaFeedbackRepo } from "@/server/services/feedback";
import type { FeedbackRepo } from "@/server/services/feedback";
import { ANCHOR, SITE, createUser, openTestDatabase, truncateAll } from "./support";

const options = { secret: "deleted-list-integration-secret" };

let prisma: PrismaClient;
let feedbackRepo: FeedbackRepo;
let repo: DeletedRepo;
let owner: AuthUser;
let author: AuthUser;
let projectId: string;
let otherProjectId: string;

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute));

async function newProject(name: string): Promise<string> {
  const project = await prisma.project.create({
    data: { ownerId: owner.id, name, baseUrl: `${SITE}/`, allowedOrigins: [] },
    select: { id: true },
  });
  return project.id;
}

async function newFeedback(pid: string, title: string): Promise<string> {
  const dto = await createFeedback(
    feedbackRepo,
    { userId: author.id, role: "Member", projectId: pid },
    {
      pageUrl: `${SITE}/pricing`,
      title,
      body: "Body",
      category: "Bug",
      priority: "Medium",
      anchor: ANCHOR,
    },
  );
  return dto.id;
}

async function newReply(feedbackId: string, body: string, createdMinute: number) {
  const row = await prisma.reply.create({
    data: { feedbackId, authorId: author.id, body, createdAt: at(createdMinute) },
    select: { id: true },
  });
  return row.id;
}

const deleteFeedback = (id: string, minute: number) =>
  prisma.feedback.update({ where: { id }, data: { deletedAt: at(minute), deletedById: owner.id } });

const deleteReply = (id: string, minute: number) =>
  prisma.reply.update({ where: { id }, data: { deletedAt: at(minute), deletedById: author.id } });

beforeAll(() => {
  ({ prisma } = openTestDatabase());
  feedbackRepo = createPrismaFeedbackRepo(fixedDb(prisma));
  repo = createPrismaDeletedRepo(fixedDb(prisma));
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await truncateAll(prisma);
  owner = await createUser(prisma, "Olive Owner");
  author = await createUser(prisma, "Ada Author");
  projectId = await newProject("Site");
  otherProjectId = await newProject("Other");
});

describe("listDeleted on the database", () => {
  it("lists deleted Feedback with its live Replies and Replies deleted on their own", async () => {
    const visible = await newFeedback(projectId, "Visible");
    const gone = await newFeedback(projectId, "Gone");
    const foreign = await newFeedback(otherProjectId, "Foreign");

    const ownReply = await newReply(visible, "Deleted on its own", 1);
    await newReply(visible, "Still visible", 2);
    const liveUnderGone = await newReply(gone, "Live under deleted", 3);
    const deletedUnderGone = await newReply(gone, "Deleted under deleted", 4);

    await deleteReply(deletedUnderGone, 5);
    await deleteReply(ownReply, 20);
    await deleteFeedback(gone, 10);
    await deleteFeedback(foreign, 30);

    const result = await listDeleted(repo, projectId, undefined, options);
    expect(result.nextCursor).toBeUndefined();
    expect(result.items).toHaveLength(2);

    const [first, second] = result.items;
    if (first?.type !== "Reply" || second?.type !== "Feedback") {
      throw new Error("expected a Reply entry then a Feedback entry");
    }
    expect(first.reply.id).toBe(ownReply);
    expect(first.feedbackTitle).toBe("Visible");
    expect(first.deletedByName).toBe("Ada Author");
    expect(first.deletedAt).toBe(at(20).toISOString());
    expect(first.canonicalUrl).toBe(`${SITE}/pricing`);

    expect(second.feedback.id).toBe(gone);
    expect(second.feedback.authorName).toBe("Ada Author");
    expect(second.deletedByName).toBe("Olive Owner");
    expect(second.deletedAt).toBe(at(10).toISOString());
    expect(second.replies.map((r) => r.id)).toEqual([liveUnderGone]);
  });

  it("pages in (deletedAt desc, id desc) order with the cursor, including ties", async () => {
    const parent = await newFeedback(projectId, "Parent");
    const total = DELETED_PAGE_SIZE + 3;
    for (let i = 0; i < total; i += 1) {
      const id = await newReply(parent, `Reply ${i}`, i);
      // Pairs of Replies share a deleted timestamp, so the ID decides their order.
      await deleteReply(id, 100 + Math.floor(i / 2));
    }

    const first = await listDeleted(repo, projectId, undefined, options);
    expect(first.items).toHaveLength(DELETED_PAGE_SIZE);
    expect(first.nextCursor).toBeDefined();
    const second = await listDeleted(repo, projectId, first.nextCursor, options);
    expect(second.items).toHaveLength(3);
    expect(second.nextCursor).toBeUndefined();

    const keys = [...first.items, ...second.items].map((item) => {
      if (item.type !== "Reply") throw new Error("expected Reply entries");
      return { at: Date.parse(item.deletedAt), id: item.reply.id };
    });
    expect(new Set(keys.map((k) => k.id)).size).toBe(total);
    const sorted = [...keys].sort((a, b) => b.at - a.at || (a.id > b.id ? -1 : 1));
    expect(keys).toEqual(sorted);
  });
});
