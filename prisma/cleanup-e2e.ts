// Deletes Acceptance_Suite data from a deployed database. Run with `pnpm e2e:cleanup`.
//
// The target is read from CLEANUP_DATABASE_URL only, never DATABASE_URL or DIRECT_URL, so the
// script cannot reach a database by accident. Without `--confirm` it is a dry run that prints
// counts. With `--confirm` it deletes the test Users' Projects (Pages, Feedback, Replies,
// Invites and Memberships cascade), their rate-limit hits, then the Users (Sessions and
// Accounts cascade), in one transaction. It stops without deleting anything when a test User
// wrote Feedback or Replies in a Project a real User owns. Connection strings are never logged.
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../apps/web/src/generated/prisma/client";
import { planCleanup } from "./cleanup-e2e-data";

async function main(): Promise<void> {
  const url = process.env.CLEANUP_DATABASE_URL;
  if (url === undefined || url.trim() === "") {
    throw new Error("Missing environment variable: CLEANUP_DATABASE_URL");
  }
  const confirm = process.argv.includes("--confirm");
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  try {
    await prisma.$transaction(async (tx) => {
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

      console.log(`Test Users: ${plan.userIds.length}`);
      console.log(`Projects they own: ${plan.projectIds.length}`);
      if (plan.blockers > 0) {
        throw new Error(
          `Stopped: ${plan.blockers} Feedback or Replies by test Users are in Projects owned by real Users.`,
        );
      }
      if (!confirm) {
        console.log("Dry run. Nothing was deleted. Add --confirm to delete.");
        return;
      }
      const projectsDeleted = await tx.project.deleteMany({
        where: { id: { in: plan.projectIds } },
      });
      await tx.rateLimitHit.deleteMany({ where: { userId: { in: plan.userIds } } });
      const usersDeleted = await tx.user.deleteMany({ where: { id: { in: plan.userIds } } });
      console.log(`Deleted ${projectsDeleted.count} Projects and ${usersDeleted.count} Users.`);
    });
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Cleanup failed.");
  process.exitCode = 1;
});
