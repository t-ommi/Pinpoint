// Helpers shared by the database integration suite. Every function here resolves the target
// through `requireTestDatabaseUrl`, so nothing can reach DATABASE_URL or DIRECT_URL.
import "dotenv/config";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../apps/web/src/generated/prisma/client";
import { checkTestDatabaseUrl, redact } from "../test-db";

const ROOT = path.resolve(import.meta.dirname, "../..");
const require = createRequire(import.meta.url);

/** Returns TEST_DATABASE_URL after the safety check, or throws without touching any database. */
export function requireTestDatabaseUrl(): string {
  const check = checkTestDatabaseUrl(process.env);
  if (!check.ok) throw new Error(`Database integration suite refused to run: ${check.reason}`);
  return check.url;
}

export function createTestClient(): PrismaClient {
  return new PrismaClient({
    adapter: new PrismaPg({ connectionString: requireTestDatabaseUrl() }),
  });
}

/** Every application table, in no particular order. `_prisma_migrations` is kept. */
export const TABLES = [
  "User",
  "Project",
  "Membership",
  "Page",
  "Feedback",
  "Reply",
  "Revision",
  "Invite",
  "RateLimitHit",
  "Account",
  "Session",
  "VerificationToken",
] as const;

export async function truncateAll(prisma: PrismaClient): Promise<void> {
  const list = TABLES.map((t) => `"${t}"`).join(", ");
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${list} CASCADE`);
}

export interface CliResult {
  readonly status: number | null;
  /** stdout and stderr with the test URL, its password and its host redacted. */
  readonly output: string;
}

/**
 * Runs a Node CLI entry point with DIRECT_URL and DATABASE_URL both replaced by the test URL.
 * dotenv never overrides variables that are already set, so prisma.config.ts and seed.ts see
 * only the test database.
 */
function runNode(entry: string, args: readonly string[]): CliResult {
  const testUrl = requireTestDatabaseUrl();
  const secrets = [testUrl, process.env.DATABASE_URL ?? "", process.env.DIRECT_URL ?? ""];
  const result = spawnSync(process.execPath, [entry, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, DIRECT_URL: testUrl, DATABASE_URL: testUrl },
    timeout: 120_000,
  });
  const output = redact(
    `${result.stdout ?? ""}${result.stderr ?? ""}${result.error?.message ?? ""}`,
    secrets,
  );
  return { status: result.status, output };
}

export function runPrisma(args: readonly string[]): CliResult {
  return runNode(
    path.join(path.dirname(require.resolve("prisma/package.json")), "build/index.js"),
    args,
  );
}

export function runSeed(): CliResult {
  return runNode(path.join(path.dirname(require.resolve("tsx/package.json")), "dist/cli.mjs"), [
    "prisma/seed.ts",
  ]);
}
