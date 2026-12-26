// Unit tests for review-token.ts (Req 8.1, 8.3, 8.4). Property 17 is covered in task 8.5.
import { SignJWT, decodeJwt, decodeProtectedHeader } from "jose";
import { describe, expect, it } from "vitest";
import {
  REVIEW_TOKEN_TTL_SECONDS,
  REVIEW_TOKEN_TYP,
  deriveReviewTokenKey,
  issueReviewToken,
  verifyReviewToken,
} from "./review-token";

const secret = "test-secret-for-review-tokens";
const opts = { secret };
const userId = "11111111-1111-4111-8111-111111111111";
const projectId = "22222222-2222-4222-8222-222222222222";
const otherProject = "33333333-3333-4333-8333-333333333333";
const t0 = new Date("2026-01-01T12:00:00.000Z");
const at = (ms: number) => new Date(t0.getTime() + ms);

describe("issueReviewToken", () => {
  it("signs HS256 with the expected claims and a 60-minute expiry", async () => {
    const issued = await issueReviewToken(userId, projectId, t0, opts);
    expect(decodeProtectedHeader(issued.token)).toEqual({ alg: "HS256", typ: "JWT" });
    const claims = decodeJwt(issued.token);
    expect(claims).toEqual({
      typ: REVIEW_TOKEN_TYP,
      sub: userId,
      pid: projectId,
      iat: t0.getTime() / 1000,
      exp: t0.getTime() / 1000 + 3600,
      jti: issued.jti,
    });
    expect(issued.expiresAt.getTime()).toBe(t0.getTime() + REVIEW_TOKEN_TTL_SECONDS * 1000);
  });

  it("gives each token a different jti", async () => {
    const a = await issueReviewToken(userId, projectId, t0, opts);
    const b = await issueReviewToken(userId, projectId, t0, opts);
    expect(a.jti).not.toBe(b.jti);
  });

  it("derives a 32-byte key that differs from the secret", () => {
    const key = deriveReviewTokenKey(secret);
    expect(key.byteLength).toBe(32);
    expect(Buffer.from(key).toString("utf8")).not.toContain(secret);
  });
});

describe("verifyReviewToken", () => {
  it("accepts a fresh token for its own Project", async () => {
    const { token, jti } = await issueReviewToken(userId, projectId, t0, opts);
    const result = await verifyReviewToken(token, projectId, at(1000), opts);
    expect(result).toEqual({
      ok: true,
      value: { userId, projectId, issuedAt: t0, expiresAt: at(3600_000), jti },
    });
  });

  it("accepts until just before exp and rejects at exp", async () => {
    const { token } = await issueReviewToken(userId, projectId, t0, opts);
    expect((await verifyReviewToken(token, projectId, at(3600_000 - 1), opts)).ok).toBe(true);
    expect(await verifyReviewToken(token, projectId, at(3600_000), opts)).toEqual({
      ok: false,
      error: { reason: "expired" },
    });
  });

  it("rejects a token for another Project", async () => {
    const { token } = await issueReviewToken(userId, projectId, t0, opts);
    expect(await verifyReviewToken(token, otherProject, t0, opts)).toEqual({
      ok: false,
      error: { reason: "wrong_project" },
    });
  });

  it("rejects a token signed with another secret", async () => {
    const { token } = await issueReviewToken(userId, projectId, t0, { secret: "other" });
    expect((await verifyReviewToken(token, projectId, t0, opts)).ok).toBe(false);
  });

  it("rejects malformed input", async () => {
    for (const token of ["", "abc", "a.b", "a.b.c.d", "a..c", "x".repeat(5000)]) {
      expect((await verifyReviewToken(token, projectId, t0, opts)).ok).toBe(false);
    }
  });

  it("rejects a changed last signature character even when it decodes to the same bytes", async () => {
    const { token } = await issueReviewToken(userId, projectId, t0, opts);
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    // A 32-byte signature leaves 2 unused bits in the last character; flip one of them.
    const index = alphabet.indexOf(token.at(-1) as string);
    const tampered = token.slice(0, -1) + alphabet[index ^ 1];
    expect(Buffer.from(tampered.split(".")[2] as string, "base64url")).toEqual(
      Buffer.from(token.split(".")[2] as string, "base64url"),
    );
    expect((await verifyReviewToken(tampered, projectId, t0, opts)).ok).toBe(false);
  });

  it("rejects a token with the right key but a wrong typ or alg", async () => {
    const key = deriveReviewTokenKey(secret);
    const exp = t0.getTime() / 1000 + 3600;
    const wrongTyp = await new SignJWT({ typ: "other", pid: projectId })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(userId)
      .setIssuedAt(t0)
      .setExpirationTime(exp)
      .setJti("j")
      .sign(key);
    expect(await verifyReviewToken(wrongTyp, projectId, t0, opts)).toEqual({
      ok: false,
      error: { reason: "invalid" },
    });
    const wrongAlg = await new SignJWT({ typ: REVIEW_TOKEN_TYP, pid: projectId })
      .setProtectedHeader({ alg: "HS512" })
      .setSubject(userId)
      .setIssuedAt(t0)
      .setExpirationTime(exp)
      .setJti("j")
      .sign(new Uint8Array(64));
    expect((await verifyReviewToken(wrongAlg, projectId, t0, opts)).ok).toBe(false);
  });
});
