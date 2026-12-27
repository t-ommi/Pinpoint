// Idempotent development seed (Req 3.12, 3.13). Run with `pnpm db:seed` (`prisma db seed`)
// after the migrations have been applied.
//
// Every write is keyed by a natural key or a fixed UUID (see seed-data.ts), so running it again
// creates no duplicate rows. Existing Users and Feedback are left as they are, except that
// seeded Feedback still at Priority None gets its seeded Priority; the Project, Memberships and
// Page are reset to the seeded values. New Feedback is created with the next free Pin number on
// the Page and its Revision 1 in the same transaction.
//
// Like the rest of the Prisma CLI, the seed connects through the direct DIRECT_URL (Req 2.3).
// Connection strings and the dev password are never logged.
import "dotenv/config";
import { hash } from "@node-rs/argon2";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../apps/web/src/generated/prisma/client";
import { DEFAULT_DEV_PASSWORD, buildSeedData } from "./seed-data";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.trim() === "") {
    throw new Error(`Missing environment variable: ${name}`);
  }
  return value;
}

async function main(): Promise<void> {
  const data = buildSeedData(requireEnv("DEMO_URL"), new Date());
  const password = process.env.SEED_PASSWORD || DEFAULT_DEV_PASSWORD;
  // argon2id is the @node-rs/argon2 default algorithm, matching the Auth_Service (Req 4.2).
  const passwordHash = await hash(password);

  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: requireEnv("DIRECT_URL") }),
  });
  try {
    await prisma.$transaction(async (tx) => {
      const userIds = new Map<string, string>();
      for (const user of data.users) {
        const row = await tx.user.upsert({
          where: { email: user.email },
          create: { name: user.name, email: user.email, passwordHash },
          update: {},
          select: { id: true },
        });
        userIds.set(user.key, row.id);
      }
      const idOf = (key: string): string => {
        const id = userIds.get(key);
        if (id === undefined) throw new Error(`Seed user not found: ${key}`);
        return id;
      };

      const project = {
        name: data.project.name,
        baseUrl: data.project.baseUrl,
        allowedOrigins: [...data.project.allowedOrigins],
        ownerId: idOf(data.project.ownerKey),
      };
      await tx.project.upsert({
        where: { id: data.project.id },
        create: { id: data.project.id, ...project },
        update: { ...project, archivedAt: null },
      });

      for (const membership of data.memberships) {
        const userId = idOf(membership.userKey);
        await tx.membership.upsert({
          where: { projectId_userId: { projectId: data.project.id, userId } },
          create: { projectId: data.project.id, userId, role: membership.role },
          update: { role: membership.role },
        });
      }

      const page = await tx.page.upsert({
        where: {
          projectId_canonicalUrl: {
            projectId: data.project.id,
            canonicalUrl: data.page.canonicalUrl,
          },
        },
        create: {
          projectId: data.project.id,
          canonicalUrl: data.page.canonicalUrl,
          title: data.page.title,
        },
        update: { title: data.page.title },
        select: { id: true },
      });

      for (const item of data.feedback) {
        const existing = await tx.feedback.findUnique({
          where: { id: item.id },
          select: { priority: true },
        });
        if (existing !== null) {
          // Seeded before Priority existed: the migration gave it None, so give it the seeded
          // Selectable_Priority. Pin number and Revision 1 come from the migration backfill.
          if (existing.priority === "NONE") {
            await tx.feedback.update({ where: { id: item.id }, data: { priority: item.priority } });
          }
          continue;
        }
        // Next free Pin number on the Page, so seeding never collides with existing Feedback.
        const { _max } = await tx.feedback.aggregate({
          where: { pageId: page.id },
          _max: { pinNumber: true },
        });
        const authorId = idOf(item.authorKey);
        const created = await tx.feedback.create({
          data: {
            id: item.id,
            pageId: page.id,
            authorId,
            title: item.title,
            body: item.body,
            category: item.category,
            status: item.status,
            priority: item.priority,
            anchor: item.anchor,
            resolvedAt: item.resolvedAt,
            pinNumber: (_max.pinNumber ?? 0) + 1,
          },
          select: { createdAt: true },
        });
        // Revision 1 holds the original content, saved by the author at creation (Req 12.2).
        await tx.revision.create({
          data: {
            feedbackId: item.id,
            version: 1,
            title: item.title,
            body: item.body,
            category: item.category,
            editorId: authorId,
            savedAt: created.createdAt,
          },
        });
      }
    });
    console.log(
      `Seeded ${data.users.length} users, 1 project, ${data.memberships.length} memberships, ` +
        `1 page and ${data.feedback.length} feedback items.`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  // Only the message: Prisma errors can include connection details in other fields.
  console.error(`Seed failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
