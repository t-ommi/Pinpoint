// Unit tests for `POST /api/projects/:projectId/review-token` (Req 5.7, 8.1, 8.2).
import { ReviewTokenResponseSchema } from "@pinpoint/shared";
import { describe, expect, it } from "vitest";
import type { MembershipRow } from "../guard";
import type { RouteDeps } from "../http";
import { unlimitedRateLimiter } from "../../../test/helpers/rate-limiter";
import { REVIEW_TOKEN_TTL_SECONDS, issueReviewToken, verifyReviewToken } from "../review-token";
import { reviewTokenRoute } from "./review-token";

const secret = "review-token-route-secret";
const appUrl = "https://app.example.test";
const userId = "11111111-1111-4111-8111-111111111111";
const projectId = "22222222-2222-4222-8222-222222222222";
const now = new Date("2026-01-01T00:00:00Z");

function route(opts: { member?: boolean; archived?: boolean; session?: boolean } = {}) {
  const { member = true, archived = false, session = true } = opts;
  const deps: Partial<RouteDeps> = {
    rateLimit: unlimitedRateLimiter,
    now: () => now,
    appUrl: () => appUrl,
    reviewTokenSecret: () => secret,
    sessionUserId: async () => (session ? userId : null),
    readMembership: async (pid, uid): Promise<MembershipRow | null> =>
      member && pid === projectId && uid === userId
        ? { role: "REVIEWER", project: { id: projectId, archivedAt: archived ? now : null } }
        : null,
    logError: () => undefined,
  };
  return reviewTokenRoute(deps);
}

function post(headers: Record<string, string> = {}) {
  return new Request(`${appUrl}/api/projects/${projectId}/review-token`, {
    method: "POST",
    headers,
  });
}

const ctx = { params: Promise.resolve({ projectId }) };

describe("POST /api/projects/:projectId/review-token", () => {
  it("issues a 60-minute token for the Session User and the path Project", async () => {
    const res = await route()(post({ origin: appUrl }), ctx);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = ReviewTokenResponseSchema.parse(await res.json());
    expect(new Date(body.expiresAt).getTime()).toBe(
      now.getTime() + REVIEW_TOKEN_TTL_SECONDS * 1000,
    );
    const verified = await verifyReviewToken(body.reviewToken, projectId, now, { secret });
    expect(verified.ok && verified.value.userId).toBe(userId);
  });

  it("gives the Not_Found_Response to a non-member (Req 8.2)", async () => {
    const res = await route({ member: false })(post(), ctx);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: { code: "not_found", message: "Not found" } });
  });

  it("gives 409 for an archived Project (Req 5.7)", async () => {
    const res = await route({ archived: true })(post(), ctx);
    expect(res.status).toBe(409);
  });

  it("is Session only: a Bearer token alone gives 401", async () => {
    const { token } = await issueReviewToken(userId, projectId, now, { secret });
    const res = await route({ session: false })(post({ authorization: `Bearer ${token}` }), ctx);
    expect(res.status).toBe(401);
  });

  it("ignores the Session cookie on a cross-origin request", async () => {
    const res = await route()(post({ origin: "https://site.example.test" }), ctx);
    expect(res.status).toBe(401);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });
});
