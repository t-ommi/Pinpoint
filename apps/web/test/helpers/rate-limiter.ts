// In-memory `WriteRateLimiter` for route tests with in-memory repositories. It applies the same
// `decideRateLimit` as the Prisma limiter. A rejected or failing write leaves no hit, like the
// rolled-back transaction of the Prisma limiter.
import { RateLimited } from "../../src/server/errors";
import { WRITE_LIMIT, WRITE_WINDOW_MS, decideRateLimit } from "../../src/server/rate-limit";
import type { WriteRateLimiter } from "../../src/server/rate-limit";

export type MemoryRateLimiter = WriteRateLimiter & {
  /** Recorded hits per User ID. */
  hits: Map<string, Date[]>;
};

/** Runs every write: for tests of other behavior, which may send more than 30 writes. */
export const unlimitedRateLimiter: WriteRateLimiter = (_userId, _now, write) => write();

export function memoryRateLimiter(
  limit: number = WRITE_LIMIT,
  windowMs: number = WRITE_WINDOW_MS,
): MemoryRateLimiter {
  const hits = new Map<string, Date[]>();
  const limiter = async <T>(userId: string, now: Date, write: () => Promise<T>): Promise<T> => {
    const previous = (hits.get(userId) ?? []).filter((t) => t.getTime() > now.getTime() - windowMs);
    const decision = decideRateLimit(previous, now, limit, windowMs);
    if (!decision.allowed) throw new RateLimited(decision.retryAfterSeconds);
    const hit = new Date(now.getTime());
    hits.set(userId, [...previous, hit]);
    try {
      return await write();
    } catch (err) {
      hits.set(
        userId,
        (hits.get(userId) ?? []).filter((t) => t !== hit),
      );
      throw err;
    }
  };
  return Object.assign(limiter, { hits });
}
