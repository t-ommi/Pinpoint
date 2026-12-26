// Prisma Client singleton (Req 2.2).
//
// Every application query goes through the PostgreSQL driver adapter on the pooled
// DATABASE_URL. The Prisma CLI uses DIRECT_URL through prisma.config.ts instead (Req 2.3).
// In development the client is kept on `globalThis` so hot reloads do not open new pools.
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";
import { getEnv } from "./env";

export function createPrismaClient(databaseUrl: string): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
}

const globalForPrisma = globalThis as unknown as { pinpointPrisma?: PrismaClient };

export const prisma: PrismaClient =
  globalForPrisma.pinpointPrisma ?? createPrismaClient(getEnv().DATABASE_URL);

if (process.env.NODE_ENV !== "production") globalForPrisma.pinpointPrisma = prisma;
