// Feature: pinpoint-mvp, Property 46: Rolling-window rate limit
//
// For any sorted sequence of a User's previous write timestamps and any current time,
// `decideRateLimit` allows the request exactly when fewer than 30 timestamps fall within the 60
// seconds before the current time, and when it rejects, `retryAfter` is an integer from 1 to 60
// after which the request would be allowed.
//
// **Validates: Requirements 31.4, 31.5**
//
// The design names the field `retryAfter`; the code calls it `retryAfterSeconds` (on the
// decision and on `RateLimited`), and the 429 sends it as the `Retry-After` header. The tests
// check `decideRateLimit` against an independent brute-force model with random limits and
// windows (the defaults 30 and 60 s included), then run request sequences through the
// in-memory limiter and through a `defineRoute` route with `rateLimit: true`.
import { ProjectParams } from "@pinpoint/shared";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { memoryRateLimiter } from "../../test/helpers/rate-limiter";
import { RateLimited } from "./errors";
import { defineRoute, json } from "./http";
import { WRITE_LIMIT, WRITE_WINDOW_MS, decideRateLimit } from "./rate-limit";
import type { RateLimitDecision } from "./rate-limit";

const appUrl = "https://app.example.test";
const projectId = "22222222-2222-4222-8222-222222222222";
const users = [
  "11111111-1111-4111-8111-111111111111",
  "44444444-4444-4444-8444-444444444444",
  "55555555-5555-4555-8555-555555555555",
] as const;
const t0 = Date.parse("2026-01-01T00:00:00Z");

/**
 * Reference model. A hit counts when it is in `(now - windowMs, now]`. When `limit` or more
 * count, the retry delay is the smallest whole number of seconds `s` (at most the window in
 * whole seconds) for which fewer than `limit` of those hits are still in the window at
 * `now + s` seconds, found by trying each `s` in turn.
 */
function reference(
  hits: readonly number[],
  now: number,
  limit: number,
  windowMs: number,
): RateLimitDecision {
  const inWindow = hits.filter((t) => t > now - windowMs && t <= now);
  if (inWindow.length < limit) return { allowed: true };
  const maxSeconds = Math.max(1, Math.ceil(windowMs / 1000));
  for (let s = 1; s <= maxSeconds; s += 1) {
    const later = now + s * 1000;
    if (inWindow.filter((t) => t > later - windowMs).length < limit) {
      return { allowed: false, retryAfterSeconds: s };
    }
  }
  return { allowed: false, retryAfterSeconds: maxSeconds };
}

const dates = (ms: readonly number[]) => ms.map((t) => new Date(t));

/** Limits and windows: the defaults, or any positive values (windows not whole seconds too). */
const limitArb = fc.oneof(fc.constant(WRITE_LIMIT), fc.integer({ min: 1, max: 40 }));
const windowArb = fc.oneof(fc.constant(WRITE_WINDOW_MS), fc.integer({ min: 1, max: 120_000 }));

/** Hit offsets from `now`: mostly in the window, with the exact boundaries and some outside. */
const offsetArb = (windowMs: number) =>
  fc.oneof(
    { weight: 2, arbitrary: fc.constantFrom(-windowMs, -windowMs + 1, -1, 0, 1) },
    { weight: 6, arbitrary: fc.integer({ min: -windowMs + 1, max: 0 }) },
    { weight: 2, arbitrary: fc.integer({ min: -3 * windowMs, max: windowMs }) },
  );

const historyArb = fc
  .record({ limit: limitArb, windowMs: windowArb, now: fc.integer({ min: 0, max: 10 ** 9 }) })
  .chain(({ limit, windowMs, now }) =>
    fc.record({
      limit: fc.constant(limit),
      windowMs: fc.constant(windowMs),
      now: fc.constant(t0 + now),
      offsets: fc.array(offsetArb(windowMs), { maxLength: 2 * limit + 10 }),
    }),
  );

describe("Property 46: Rolling-window rate limit", () => {
  it("decideRateLimit matches the reference model for any hit history, in any order", () => {
    fc.assert(
      fc.property(historyArb, ({ limit, windowMs, now, offsets }) => {
        const hits = offsets.map((o) => now + o);
        const expected = reference(hits, now, limit, windowMs);
        const actual = decideRateLimit(dates(hits), new Date(now), limit, windowMs);
        expect(actual).toEqual(expected);
        // Order does not matter.
        const sorted = [...hits].sort((a, b) => a - b);
        expect(decideRateLimit(dates(sorted), new Date(now), limit, windowMs)).toEqual(expected);
        expect(decideRateLimit(dates(sorted.reverse()), new Date(now), limit, windowMs)).toEqual(
          expected,
        );
        if (!actual.allowed) {
          expect(Number.isInteger(actual.retryAfterSeconds)).toBe(true);
          expect(actual.retryAfterSeconds).toBeGreaterThanOrEqual(1);
          expect(actual.retryAfterSeconds).toBeLessThanOrEqual(
            Math.max(1, Math.ceil(windowMs / 1000)),
          );
        }
        // The defaults are 30 writes per 60 seconds (Req 31.4).
        if (limit === WRITE_LIMIT && windowMs === WRITE_WINDOW_MS) {
          expect(decideRateLimit(dates(hits), new Date(now))).toEqual(expected);
          if (!actual.allowed) expect(actual.retryAfterSeconds).toBeLessThanOrEqual(60);
        }
      }),
      { numRuns: 300 },
    );
  });

  it("allows a retry after exactly retryAfterSeconds, and not a whole second earlier", () => {
    fc.assert(
      fc.property(historyArb, ({ limit, windowMs, now, offsets }) => {
        // Earlier writes only: nothing recorded after the rejected request.
        const hits = dates(offsets.map((o) => now + Math.min(0, o)));
        const decision = decideRateLimit(hits, new Date(now), limit, windowMs);
        if (decision.allowed) return;
        const retryAt = now + decision.retryAfterSeconds * 1000;
        expect(decideRateLimit(hits, new Date(retryAt), limit, windowMs)).toEqual({
          allowed: true,
        });
        if (decision.retryAfterSeconds > 1) {
          expect(decideRateLimit(hits, new Date(retryAt - 1000), limit, windowMs).allowed).toBe(
            false,
          );
        }
      }),
      { numRuns: 300 },
    );
  });

  const stepArb = (limit: number, windowMs: number) =>
    fc.record({
      user: fc.integer({ min: 0, max: users.length - 1 }),
      gapMs: fc.oneof(
        fc.constant(0),
        fc.integer({ min: 0, max: Math.ceil((2 * windowMs) / limit) }),
        fc.integer({ min: 0, max: windowMs }),
      ),
      /** Retry the previous request at its Retry-After time when it was rejected. */
      retry: fc.boolean(),
    });

  const simulationArb = fc
    .record({
      limit: fc.integer({ min: 1, max: 10 }),
      windowMs: fc.oneof(fc.constant(WRITE_WINDOW_MS), fc.integer({ min: 1000, max: 20_000 })),
    })
    .chain(({ limit, windowMs }) =>
      fc.record({
        limit: fc.constant(limit),
        windowMs: fc.constant(windowMs),
        steps: fc.array(stepArb(limit, windowMs), { maxLength: 120 }),
      }),
    );

  it("never accepts more than `limit` writes per User in any window, and rejections record nothing", async () => {
    await fc.assert(
      fc.asyncProperty(simulationArb, async ({ limit, windowMs, steps }) => {
        const limiter = memoryRateLimiter(limit, windowMs);
        const accepted = users.map((): number[] => []);
        let clock = t0;
        let lastRejection: { user: number; at: number; retryAfterSeconds: number } | null = null;

        for (const step of steps) {
          const retrying = step.retry && lastRejection !== null;
          let user = step.user;
          if (retrying && lastRejection) {
            user = lastRejection.user;
            clock = lastRejection.at + lastRejection.retryAfterSeconds * 1000;
          } else {
            clock += step.gapMs;
          }
          const id = users[user]!;
          // Each User's outcome depends only on that User's accepted writes.
          const expected = reference(accepted[user]!, clock, limit, windowMs);
          const before = (limiter.hits.get(id) ?? []).map((d) => d.getTime());
          let writes = 0;
          let decision: RateLimitDecision;
          try {
            await limiter(id, new Date(clock), async () => {
              writes += 1;
            });
            decision = { allowed: true };
          } catch (err) {
            expect(err).toBeInstanceOf(RateLimited);
            decision = {
              allowed: false,
              retryAfterSeconds: (err as RateLimited).retryAfterSeconds,
            };
          }
          expect(decision).toEqual(expected);
          if (retrying) expect(decision.allowed).toBe(true);

          if (decision.allowed) {
            expect(writes).toBe(1);
            accepted[user]!.push(clock);
            lastRejection = null;
          } else {
            expect(writes).toBe(0);
            const after = (limiter.hits.get(id) ?? []).map((d) => d.getTime());
            expect(after).toEqual(before);
            lastRejection = { user, at: clock, retryAfterSeconds: decision.retryAfterSeconds };
          }
        }

        // The busiest window ends at an accepted write, so checking those covers every window.
        for (const times of accepted) {
          for (const end of times) {
            const count = times.filter((t) => t > end - windowMs && t <= end).length;
            expect(count).toBeLessThanOrEqual(limit);
          }
        }
      }),
      { numRuns: 100 },
    );
  });

  const routeArb = fc.record({
    limit: fc.integer({ min: 1, max: 5 }),
    steps: fc.array(
      fc.record({
        user: fc.integer({ min: 0, max: 1 }),
        gapMs: fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 30_000 })),
      }),
      { maxLength: 30 },
    ),
  });

  it("through defineRoute, a rejected write is a 429 with Retry-After = retryAfterSeconds and runs no handler", async () => {
    await fc.assert(
      fc.asyncProperty(routeArb, async ({ limit, steps }) => {
        let clock = t0;
        let caller: string = users[0];
        let handled = 0;
        const route = defineRoute(
          {
            op: "feedback.status",
            rateLimit: true,
            params: ProjectParams,
            body: z.strictObject({ title: z.string().min(1) }),
            handler: () => {
              handled += 1;
              return json({ handled }, { status: 201 });
            },
          },
          {
            now: () => new Date(clock),
            appUrl: () => appUrl,
            sessionUserId: async () => caller,
            readMembership: async () => ({
              role: "MEMBER",
              project: { id: projectId, archivedAt: null },
            }),
            rateLimit: memoryRateLimiter(limit),
            logError: () => undefined,
          },
        );
        const accepted = [[], []] as number[][];

        for (const step of steps) {
          clock += step.gapMs;
          caller = users[step.user]!;
          const expected = reference(accepted[step.user]!, clock, limit, WRITE_WINDOW_MS);
          const handledBefore = handled;
          const res = await route(
            new Request(`${appUrl}/api/projects/${projectId}/feedback`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ title: "x" }),
            }),
            { params: Promise.resolve({ projectId }) },
          );
          if (expected.allowed) {
            expect(res.status).toBe(201);
            expect(handled).toBe(handledBefore + 1);
            accepted[step.user]!.push(clock);
          } else {
            expect(res.status).toBe(429);
            expect(res.headers.get("Retry-After")).toBe(String(expected.retryAfterSeconds));
            const body = (await res.json()) as { error: { code: string } };
            expect(body.error.code).toBe("rate_limited");
            expect(handled).toBe(handledBefore);
          }
        }
      }),
      { numRuns: 100 },
    );
  });
});
