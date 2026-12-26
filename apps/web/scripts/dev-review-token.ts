// Development-only Review_Token minter. The Widget signs in through the `/widget-auth` popup and
// does not use this script; the widget-slice end-to-end test uses it to skip the popup.
//
//   pnpm --filter @pinpoint/web dev:review-token [--email owner@example.test] [--project <uuid>]
//
// Defaults to the seeded Owner and the seeded Project. The User must be a member of the Project.
// Prints the token on stdout and a short note on stderr. Refuses to run when
// NODE_ENV=production. Never prints AUTH_SECRET or connection strings.
import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PrismaPg } from "@prisma/adapter-pg";
import { UuidSchema, normalizeEmail } from "@pinpoint/shared";
import { SEED_PROJECT_ID, SEED_USERS } from "../../../prisma/seed-data";
import { PrismaClient } from "../src/generated/prisma/client";
import { getEnv } from "../src/server/env";
import { issueReviewToken } from "../src/server/review-token";

export type DevTokenArgs = { email: string; projectId: string };

export const DEFAULT_DEV_EMAIL = SEED_USERS[0]?.email ?? "owner@example.test";

/** Throws unless the process is clearly not production. */
export function assertDevelopment(nodeEnv: string | undefined): void {
  if (nodeEnv === "production") {
    throw new Error("dev-review-token is for development only and refuses to run in production.");
  }
}

/** Parses `--email <email>` and `--project <uuid>`, with the seed defaults. */
export function parseDevTokenArgs(argv: readonly string[]): DevTokenArgs {
  let email = DEFAULT_DEV_EMAIL;
  let projectId = SEED_PROJECT_ID;
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === "--") continue;
    if ((flag === "--email" || flag === "--project") && value !== undefined) {
      if (flag === "--email") email = value;
      else projectId = value;
      i += 1;
    } else {
      throw new Error(`Unknown or incomplete argument: ${flag}`);
    }
  }
  if (!UuidSchema.safeParse(projectId).success) throw new Error("--project must be a UUID.");
  return { email: normalizeEmail(email), projectId };
}

function loadLocalEnvFiles(): void {
  // Repo root .env, then apps/web/.env.local. Existing variables are not overwritten.
  for (const relative of ["../../../.env", "../.env.local"]) {
    const path = fileURLToPath(new URL(relative, import.meta.url));
    if (existsSync(path)) process.loadEnvFile(path);
  }
}

async function main(): Promise<void> {
  assertDevelopment(process.env.NODE_ENV);
  const args = parseDevTokenArgs(process.argv.slice(2));
  loadLocalEnvFiles();
  assertDevelopment(process.env.NODE_ENV);
  const env = getEnv();

  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: env.DATABASE_URL }),
  });
  try {
    const user = await prisma.user.findUnique({
      where: { email: args.email },
      select: { id: true },
    });
    const membership =
      user &&
      (await prisma.membership.findUnique({
        where: { projectId_userId: { projectId: args.projectId, userId: user.id } },
        select: { id: true },
      }));
    if (!user || !membership) {
      throw new Error("No such User, or the User is not a member of the Project. Run db:seed.");
    }
    const issued = await issueReviewToken(user.id, args.projectId, new Date(), {
      secret: env.AUTH_SECRET,
    });
    console.error(
      `Review_Token for ${args.email} on project ${args.projectId}, ` +
        `expires ${issued.expiresAt.toISOString()}. ` +
        `Store it in sessionStorage under "pinpoint:token:${args.projectId}".`,
    );
    console.log(issued.token);
  } finally {
    await prisma.$disconnect();
  }
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  main().catch((error: unknown) => {
    // Only the message: Prisma errors can include connection details in other fields.
    console.error(
      `dev-review-token failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  });
}
