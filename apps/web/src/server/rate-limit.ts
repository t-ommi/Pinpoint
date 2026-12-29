// Write rate limiting (design "Rate limiting"; Req 31.4, 31.5).
//
// Each User gets at most 30 write requests to the Feedback, Reply, Invite and Review_Token
// endpoints combined in any rolling 60-second window. `defineRoute` calls the `WriteRateLimiter`
// for routes with `rateLimit: true`, after the Permission_Guard and before the handler. The
// Prisma limiter runs the check and the handler in one transaction:
//
//   1. `pg_advisory_xact_lock(hashtext(userId))` serializes one User's writes.
//   2. Read the User's hits with `createdAt > now - 60 s`, ascending.
//   3. `decideRateLimit`: 30 or more hits rejects with `RateLimited` (429 + `Retry-After`).
//   4. Insert a hit for this request.
//   5. Delete the User's hits older than the window.
//   6. Run the handler with its repositories joined to the same transaction (db-source.ts).
//
// A rejected request throws before the handler, and a failing handler rolls the hit back with
// its own writes, so neither leaves any row behind.
import type { Prisma } from "@/generated/prisma/client";
import { appDb, runInTransaction } from "./db-source";
import type { DbSource } from "./db-source";
import { RateLimited } from "./errors";

/** Most write requests per User in one window (Req 31.4, assumed). */
export const WRITE_LIMIT = 30;
/** Rolling window length: 60 seconds (Req 31.4). */
export const WRITE_WINDOW_MS = 60_000;

export type RateLimitDecision = { allowed: true } | { allowed: false; retryAfterSeconds: number };

/**
 * Pure rolling-window decision. `timestamps` are the User's earlier writes in any order; only
 * those in `(now - windowMs, now]` count. The request is allowed when fewer than `limit` count.
 * Otherwise `retryAfterSeconds` is the whole number of seconds, from 1 to `windowMs / 1000`,
 * after which enough of them have left the window for one more request.
 */
export function decideRateLimit(
  timestamps: readonly Date[],
  now: Date,
  limit: number = WRITE_LIMIT,
  windowMs: number = WRITE_WINDOW_MS,
): RateLimitDecision {
  const nowMs = now.getTime();
  const inWindow = timestamps
    .map((t) => t.getTime())
    .filter((t) => t > nowMs - windowMs && t <= nowMs)
    .sort((a, b) => a - b);
  if (inWindow.length < limit) return { allowed: true };
  // Allowed again once the hit `limit` places from the newest is at least `windowMs` old.
  const blocking = inWindow[inWindow.length - limit] ?? nowMs;
  const seconds = Math.ceil((blocking + windowMs - nowMs) / 1000);
  const maxSeconds = Math.max(1, Math.ceil(windowMs / 1000));
  return { allowed: false, retryAfterSeconds: Math.min(maxSeconds, Math.max(1, seconds)) };
}

/**
 * Counts this request against the User's limit inside the transaction `tx`, throwing
 * `RateLimited` when it is over. Steps 1 to 5 of the file comment.
 */
export async function checkWriteRateLimit(
  tx: Prisma.TransactionClient,
  userId: string,
  now: Date,
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}))`;
  const windowStart = new Date(now.getTime() - WRITE_WINDOW_MS);
  const hits = await tx.rateLimitHit.findMany({
    where: { userId, createdAt: { gt: windowStart } },
    orderBy: { createdAt: "asc" },
    select: { createdAt: true },
  });
  const decision = decideRateLimit(
    hits.map((h) => h.createdAt),
    now,
  );
  if (!decision.allowed) throw new RateLimited(decision.retryAfterSeconds);
  await tx.rateLimitHit.create({ data: { userId, createdAt: now } });
  await tx.rateLimitHit.deleteMany({ where: { userId, createdAt: { lte: windowStart } } });
}

/**
 * Runs `write` for `userId` when the User is under the limit, otherwise throws `RateLimited`
 * without running it.
 */
export type WriteRateLimiter = <T>(
  userId: string,
  now: Date,
  write: () => Promise<T>,
) => Promise<T>;

/**
 * Interactive transaction limits for a rate-limited write and its handler. One User's writes
 * hold pool connections while they queue on the advisory lock, so a burst waits for a
 * connection for roughly (burst - pool size) transactions; `maxWait` covers a burst of 35
 * against a remote database.
 */
const TRANSACTION_OPTIONS = { maxWait: 20_000, timeout: 15_000 } as const;

/** The Prisma limiter on the client from `db`; database tests pass a test client. */
export function createPrismaRateLimiter(db: DbSource): WriteRateLimiter {
  return async (userId, now, write) => {
    const prisma = await db();
    return prisma.$transaction(async (tx) => {
      await checkWriteRateLimit(tx, userId, now);
      return runInTransaction(tx, write);
    }, TRANSACTION_OPTIONS);
  };
}

export const prismaRateLimiter: WriteRateLimiter = createPrismaRateLimiter(appDb);
