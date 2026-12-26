// Unit tests for write rate limiting (Req 31.4, 31.5): the pure `decideRateLimit`, the 429
// response with `Retry-After`, the place of the check in the `defineRoute` pipeline, and the
// transaction scope that lets the handler's writes join the rate-limit transaction. The database
// limiter itself is covered by the integration tests of task 16.7.
import { ProjectParams } from "@pinpoint/shared";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { memoryRateLimiter } from "../../test/helpers/rate-limiter";
import { appDb, fixedDb, inTransactionScope, runInTransaction } from "./db-source";
import { RateLimited } from "./errors";
import type { MembershipRow } from "./guard";
import { defineRoute, json, toErrorResponse } from "./http";
import type { RouteDeps } from "./http";
import { WRITE_LIMIT, WRITE_WINDOW_MS, decideRateLimit } from "./rate-limit";
import type { WriteRateLimiter } from "./rate-limit";
import { reviewTokenRoute } from "./routes/review-token";

const appUrl = "https://app.example.test";
const userId = "11111111-1111-4111-8111-111111111111";
const otherUser = "44444444-4444-4444-8444-444444444444";
const projectId = "22222222-2222-4222-8222-222222222222";
const t0 = new Date("2026-01-01T00:00:00Z");
const at = (ms: number) => new Date(t0.getTime() + ms);

describe("decideRateLimit", () => {
  it("uses 30 writes per 60 seconds by default (Req 31.4)", () => {
    expect(WRITE_LIMIT).toBe(30);
    expect(WRITE_WINDOW_MS).toBe(60_000);
  });

  it("allows the 30th write in a window and rejects the 31st (Req 31.4, 31.5)", () => {
    const hits = Array.from({ length: 29 }, (_, i) => at(i * 1000));
    expect(decideRateLimit(hits, at(29_000))).toEqual({ allowed: true });
    expect(decideRateLimit([...hits, at(29_000)], at(30_000))).toEqual({
      allowed: false,
      retryAfterSeconds: 30,
    });
  });

  it("ignores hits that left the rolling window", () => {
    const hits = Array.from({ length: 30 }, () => t0);
    expect(decideRateLimit(hits, at(59_999)).allowed).toBe(false);
    expect(decideRateLimit(hits, at(60_000))).toEqual({ allowed: true });
  });

  it("waits for the oldest blocking hit, rounded up and clamped to 1..60 seconds", () => {
    const burst = Array.from({ length: 30 }, () => t0);
    expect(decideRateLimit(burst, t0)).toEqual({ allowed: false, retryAfterSeconds: 60 });
    expect(decideRateLimit(burst, at(59_500))).toEqual({ allowed: false, retryAfterSeconds: 1 });
    expect(decideRateLimit(burst, at(58_001))).toEqual({ allowed: false, retryAfterSeconds: 2 });
  });

  it("uses the hit `limit` places from the newest when more than `limit` are in the window", () => {
    const hits = [
      ...Array.from({ length: 5 }, () => t0),
      ...Array.from({ length: 30 }, () => at(10_000)),
    ];
    expect(decideRateLimit(hits, at(20_000))).toEqual({ allowed: false, retryAfterSeconds: 50 });
  });

  it("accepts unsorted timestamps and custom limits", () => {
    expect(decideRateLimit([at(2000), at(0), at(1000)], at(3000), 3, 10_000)).toEqual({
      allowed: false,
      retryAfterSeconds: 7,
    });
    expect(decideRateLimit([at(2000), at(0)], at(3000), 3, 10_000)).toEqual({ allowed: true });
  });
});

describe("RateLimited response", () => {
  it("is 429 with a whole-second Retry-After and a fixed message", async () => {
    const res = toErrorResponse(new RateLimited(12));
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("12");
    expect(await res.json()).toEqual({
      error: { code: "rate_limited", message: "Too many changes. Try again in 12 seconds." },
    });
  });
});

describe("defineRoute with rateLimit", () => {
  type State = { role: MembershipRow["role"] | null; archived: boolean; clock: Date };

  function setup(limiter: WriteRateLimiter = memoryRateLimiter()) {
    const state: State = { role: "MEMBER", archived: false, clock: t0 };
    let handled = 0;
    let caller = userId;
    const deps: Partial<RouteDeps> = {
      now: () => state.clock,
      appUrl: () => appUrl,
      sessionUserId: async () => caller,
      readMembership: async (pid) =>
        state.role !== null && pid === projectId
          ? { role: state.role, project: { id: projectId, archivedAt: state.archived ? t0 : null } }
          : null,
      rateLimit: limiter,
      logError: () => undefined,
    };
    const route = defineRoute(
      {
        // Member minimum and rejected on an archived Project.
        op: "feedback.status",
        rateLimit: true,
        params: ProjectParams,
        body: z.strictObject({ title: z.string().min(1) }),
        handler: () => {
          handled += 1;
          return json({ handled }, { status: 201 });
        },
      },
      deps,
    );
    const send = (body: unknown = { title: "x" }, pid = projectId) =>
      route(
        new Request(`${appUrl}/api/projects/${pid}/feedback`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ projectId: pid }) },
      );
    return {
      state,
      send,
      handled: () => handled,
      as: (id: string) => {
        caller = id;
      },
    };
  }

  it("processes 30 writes in a window and rejects the 31st with 429 without running the handler", async () => {
    const s = setup();
    for (let i = 0; i < WRITE_LIMIT; i += 1) {
      s.state.clock = at(i * 1000);
      expect((await s.send()).status).toBe(201);
    }
    s.state.clock = at(30_000);
    const res = await s.send();
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("30");
    expect(res.headers.get("x-request-id")).not.toBeNull();
    expect(s.handled()).toBe(WRITE_LIMIT);

    // The rejected request recorded no hit, so the first hit leaving the window frees one slot.
    s.state.clock = at(60_000);
    expect((await s.send()).status).toBe(201);
    expect((await s.send()).status).toBe(429);
  });

  it("counts each User separately", async () => {
    const s = setup(memoryRateLimiter(1));
    expect((await s.send()).status).toBe(201);
    expect((await s.send()).status).toBe(429);
    s.as(otherUser);
    expect((await s.send()).status).toBe(201);
  });

  it("runs after the 400, 404, 403 and archived 409 checks, which count no hit", async () => {
    const calls: string[] = [];
    const s = setup(async (uid, _now, write) => {
      calls.push(uid);
      return write();
    });
    expect((await s.send({ title: "" })).status).toBe(400);
    s.state.role = null;
    expect((await s.send()).status).toBe(404);
    s.state.role = "REVIEWER";
    expect((await s.send()).status).toBe(403);
    s.state.role = "MEMBER";
    s.state.archived = true;
    expect((await s.send()).status).toBe(409);
    expect(calls).toEqual([]);
    s.state.archived = false;
    expect((await s.send()).status).toBe(201);
    expect(calls).toEqual([userId]);
  });

  it("gives 409 rather than 429 on an archived Project over the limit", async () => {
    const s = setup(async () => {
      throw new RateLimited(5);
    });
    s.state.archived = true;
    expect((await s.send()).status).toBe(409);
    s.state.archived = false;
    expect((await s.send()).status).toBe(429);
    expect(s.handled()).toBe(0);
  });

  it("does not count a write whose handler fails", async () => {
    const limiter = memoryRateLimiter(1);
    const route = defineRoute(
      {
        op: "feedback.create",
        rateLimit: true,
        params: ProjectParams,
        handler: () => {
          throw new Error("boom");
        },
      },
      {
        now: () => t0,
        appUrl: () => appUrl,
        sessionUserId: async () => userId,
        readMembership: async () => ({
          role: "OWNER",
          project: { id: projectId, archivedAt: null },
        }),
        rateLimit: limiter,
        logError: () => undefined,
      },
    );
    const res = await route(
      new Request(`${appUrl}/api/projects/${projectId}/feedback`, { method: "POST" }),
      {
        params: Promise.resolve({ projectId }),
      },
    );
    expect(res.status).toBe(500);
    expect(limiter.hits.get(userId) ?? []).toEqual([]);
  });

  it("refuses a rate limit on a route without authentication", () => {
    expect(() => defineRoute({ auth: "none", rateLimit: true, handler: () => json({}) })).toThrow(
      /needs authentication/,
    );
  });
});

describe("POST review-token", () => {
  it("is rate limited", async () => {
    const route = reviewTokenRoute({
      now: () => t0,
      appUrl: () => appUrl,
      reviewTokenSecret: () => "rate-limit-test-secret",
      sessionUserId: async () => userId,
      readMembership: async () => ({
        role: "REVIEWER",
        project: { id: projectId, archivedAt: null },
      }),
      rateLimit: memoryRateLimiter(1),
      logError: () => undefined,
    });
    const send = () =>
      route(new Request(`${appUrl}/api/projects/${projectId}/review-token`, { method: "POST" }), {
        params: Promise.resolve({ projectId }),
      });
    expect((await send()).status).toBe(200);
    const res = await send();
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("60");
  });
});

describe("runInTransaction", () => {
  // A stand-in transaction client: the scope only passes it around and never calls the database.
  const tx = { marker: "tx" } as unknown as Prisma.TransactionClient;
  const client = { marker: "client" } as unknown as Parameters<typeof fixedDb>[0];

  it("makes every DbSource resolve to the transaction while the write runs", async () => {
    const source = fixedDb(client);
    expect(inTransactionScope()).toBe(false);
    expect(await source()).toBe(client);
    await runInTransaction(tx, async () => {
      expect(inTransactionScope()).toBe(true);
      const inside = (await source()) as unknown as { marker: string };
      expect(inside.marker).toBe("tx");
      expect(((await appDb()) as unknown as { marker: string }).marker).toBe("tx");
    });
    expect(await source()).toBe(client);
  });

  it("runs a nested $transaction on the outer transaction", async () => {
    await runInTransaction(tx, async () => {
      const db = await fixedDb(client)();
      const seen = await db.$transaction(
        async (inner) => (inner as unknown as { marker: string }).marker,
      );
      expect(seen).toBe("tx");
      const results = await db.$transaction([Promise.resolve(1), Promise.resolve(2)] as never);
      expect(results).toEqual([1, 2]);
    });
  });
});
