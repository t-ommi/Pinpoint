// Deletes Acceptance_Suite data from a deployed database. Run with `pnpm e2e:cleanup`.
//
// The target is read from CLEANUP_DATABASE_URL only, never DATABASE_URL or DIRECT_URL, so the
// script cannot reach a database by accident. Without `--confirm` it is a dry run that prints
// counts. With `--confirm` it deletes the test Users' Projects (Pages, Feedback, Replies,
// Invites and Memberships cascade), their rate-limit hits, then the Users (Sessions and
// Accounts cascade), in one transaction. It stops without deleting anything when a test User
// wrote Feedback or Replies in a Project a real User owns. Connection strings are never logged.
//
// It needs only the privileges in prisma/cleanup-role.sql, so it can run as that role.
import { pathToFileURL } from "node:url";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../apps/web/src/generated/prisma/client";
import { planCleanup } from "./cleanup-e2e-data";

export type CleanupResult = {
  users: number;
  projects: number;
  deleted: boolean;
};

/** Plans and, with `confirm`, deletes the test data in one transaction. Throws on blockers. */
export async function runCleanup(
  prisma: PrismaClient,
  { confirm, log = console.log }: { confirm: boolean; log?: (line: string) => void },
): Promise<CleanupResult> {
  return prisma.$transaction(async (tx) => {
    const users = await tx.user.findMany({
      where: { email: { startsWith: "run-", endsWith: "@example.com" } },
      select: { id: true, email: true, name: true },
    });
    const candidateIds = users.map((user) => user.id);
    const [projects, feedback, replies] = await Promise.all([
      tx.project.findMany({
        where: { ownerId: { in: candidateIds } },
        select: { id: true, ownerId: true },
      }),
      tx.feedback.findMany({
        where: { authorId: { in: candidateIds } },
        select: { authorId: true, page: { select: { projectId: true } } },
      }),
      tx.reply.findMany({
        where: { authorId: { in: candidateIds } },
        select: {
          authorId: true,
          feedback: { select: { page: { select: { projectId: true } } } },
        },
      }),
    ]);
    const plan = planCleanup({
      users,
      projects,
      authoredIn: [
        ...feedback.map((row) => ({ authorId: row.authorId, projectId: row.page.projectId })),
        ...replies.map((row) => ({
          authorId: row.authorId,
          projectId: row.feedback.page.projectId,
        })),
      ],
    });

    log(`Test Users: ${plan.userIds.length}`);
    log(`Projects they own: ${plan.projectIds.length}`);
    if (plan.blockers > 0) {
      throw new Error(
        `Stopped: ${plan.blockers} Feedback or Replies by test Users are in Projects owned by real Users.`,
      );
    }
    const counts = { users: plan.userIds.length, projects: plan.projectIds.length };
    if (!confirm) {
      log("Dry run. Nothing was deleted. Add --confirm to delete.");
      return { ...counts, deleted: false };
    }
    const projectsDeleted = await tx.project.deleteMany({
      where: { id: { in: plan.projectIds } },
    });
    await tx.rateLimitHit.deleteMany({ where: { userId: { in: plan.userIds } } });
    const usersDeleted = await tx.user.deleteMany({ where: { id: { in: plan.userIds } } });
    log(`Deleted ${projectsDeleted.count} Projects and ${usersDeleted.count} Users.`);
    return { users: usersDeleted.count, projects: projectsDeleted.count, deleted: true };
  });
}

async function main(): Promise<void> {
  const url = process.env.CLEANUP_DATABASE_URL;
  if (url === undefined || url.trim() === "") {
    throw new Error("Missing environment variable: CLEANUP_DATABASE_URL");
  }
  const confirm = process.argv.includes("--confirm");
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  try {
    await runCleanup(prisma, { confirm });
  } finally {
    await prisma.$disconnect();
  }
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "Cleanup failed.");
    process.exitCode = 1;
  });
}
