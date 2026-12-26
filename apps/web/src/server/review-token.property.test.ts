// Feature: pinpoint-mvp, Property 17: Review_Token verification
//
// **Validates: Requirements 8.1, 8.3, 8.4**
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { REVIEW_TOKEN_TTL_SECONDS, issueReviewToken, verifyReviewToken } from "./review-token";

const RUNS = { numRuns: 100 };

const secret = fc.string({ minLength: 32, maxLength: 64 });
/** Real IDs are UUIDs, but the token must carry any non-empty string unchanged. */
const id = fc.oneof(fc.uuid(), fc.string({ minLength: 1, maxLength: 40 }));
/** Issue times between 2000-01-01 and 2100-01-01, in milliseconds. */
const issueTime = fc
  .integer({ min: 946_684_800_000, max: 4_102_444_800_000 })
  .map((ms) => new Date(ms));

const BASE64URL_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
/** Any replacement character: base64url, the separator, or something outside the alphabet. */
const replacementChar = fc.oneof(
  fc.constantFrom(...BASE64URL_CHARS, "."),
  fc.string({ minLength: 1, maxLength: 1 }),
);

const expSecondsOf = (issuedAt: Date): number =>
  Math.floor(issuedAt.getTime() / 1000) + REVIEW_TOKEN_TTL_SECONDS;

describe("Property 17: Review_Token verification", () => {
  it("verifies for the matching Project at every time before exp", async () => {
    await fc.assert(
      fc.asyncProperty(
        secret,
        id,
        id,
        issueTime,
        fc.double({ min: 0, max: 1, maxExcluded: true, noNaN: true }),
        async (s, userId, projectId, t, fraction) => {
          const exp = expSecondsOf(t);
          const issued = await issueReviewToken(userId, projectId, t, { secret: s });
          expect(issued.expiresAt.getTime()).toBe(exp * 1000);

          // A check time in [t, exp) in milliseconds.
          const span = exp * 1000 - t.getTime();
          const now = new Date(t.getTime() + Math.floor(fraction * span));
          const result = await verifyReviewToken(issued.token, projectId, now, { secret: s });
          expect(result).toEqual({
            ok: true,
            value: {
              userId,
              projectId,
              issuedAt: new Date(Math.floor(t.getTime() / 1000) * 1000),
              expiresAt: new Date(exp * 1000),
              jti: issued.jti,
            },
          });
        },
      ),
      RUNS,
    );
  });

  it("rejects as expired at and after exp", async () => {
    await fc.assert(
      fc.asyncProperty(
        secret,
        id,
        id,
        issueTime,
        fc.integer({ min: 0, max: 400 * 24 * 3600 * 1000 }),
        async (s, userId, projectId, t, after) => {
          const { token, expiresAt } = await issueReviewToken(userId, projectId, t, { secret: s });
          const now = new Date(expiresAt.getTime() + after);
          const result = await verifyReviewToken(token, projectId, now, { secret: s });
          expect(result).toEqual({ ok: false, error: { reason: "expired" } });
        },
      ),
      RUNS,
    );
  });

  it("rejects any other path Project ID", async () => {
    await fc.assert(
      fc.asyncProperty(
        secret,
        id,
        id,
        id,
        issueTime,
        async (s, userId, projectId, otherProjectId, t) => {
          fc.pre(otherProjectId !== projectId);
          const { token } = await issueReviewToken(userId, projectId, t, { secret: s });
          const result = await verifyReviewToken(token, otherProjectId, t, { secret: s });
          expect(result).toEqual({ ok: false, error: { reason: "wrong_project" } });
        },
      ),
      RUNS,
    );
  });

  it("rejects a token with any single changed character", async () => {
    await fc.assert(
      fc.asyncProperty(
        secret,
        id,
        id,
        issueTime,
        fc.nat(),
        replacementChar,
        async (s, userId, projectId, t, position, replacement) => {
          const { token } = await issueReviewToken(userId, projectId, t, { secret: s });
          const index = position % token.length;
          fc.pre(token[index] !== replacement);
          const mutated = token.slice(0, index) + replacement + token.slice(index + 1);
          const result = await verifyReviewToken(mutated, projectId, t, { secret: s });
          expect(result.ok).toBe(false);
        },
      ),
      RUNS,
    );
  });

  it("rejects a token signed with a different secret", async () => {
    await fc.assert(
      fc.asyncProperty(
        secret,
        secret,
        id,
        id,
        issueTime,
        async (s, other, userId, projectId, t) => {
          fc.pre(s !== other);
          const { token } = await issueReviewToken(userId, projectId, t, { secret: s });
          const result = await verifyReviewToken(token, projectId, t, { secret: other });
          expect(result).toEqual({ ok: false, error: { reason: "invalid" } });
        },
      ),
      RUNS,
    );
  });
});
