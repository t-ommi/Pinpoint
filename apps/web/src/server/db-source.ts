// Where the Prisma implementations get their client.
//
// Route handlers use `appDb`, which imports the singleton from db.ts lazily, so modules that
// only use the pure parts do not read the environment or open a database pool. Database
// integration tests pass `fixedDb(client)` with a client bound to TEST_DATABASE_URL instead.
import type { PrismaClient } from "@/generated/prisma/client";

export type DbSource = () => Promise<PrismaClient>;

/** The application singleton on DATABASE_URL. */
export const appDb: DbSource = async () => (await import("./db")).prisma;

/** Always the given client. */
export function fixedDb(client: PrismaClient): DbSource {
  return async () => client;
}
