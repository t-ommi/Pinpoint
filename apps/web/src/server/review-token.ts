// Review_Tokens (Req 8.1, 8.3, 8.4).
//
// A Review_Token is a compact JWS signed with HS256. The key is derived from AUTH_SECRET with
// HKDF-SHA256 and a purpose-specific `info`, so the Auth.js and cursor keys never equal it.
// Claims: { typ: "pinpoint.review", sub: userId, pid: projectId, iat, exp, jti }, with
// exp = iat + 60 minutes. Verification is stateless; Membership is re-checked per request by
// the Permission_Guard (Req 8.5).
//
// Both functions take the clock and, optionally, the secret as arguments so they can be tested
// without the environment.
import { hkdfSync, randomUUID } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import type { Result } from "@pinpoint/shared";
import { getEnv } from "./env";

export const REVIEW_TOKEN_TYP = "pinpoint.review";
export const REVIEW_TOKEN_TTL_SECONDS = 60 * 60;
export const REVIEW_TOKEN_HKDF_INFO = "pinpoint-review-token-v1";
const ALG = "HS256";
/** Longer inputs are rejected before any parsing. A real token is a few hundred bytes. */
const MAX_TOKEN_LENGTH = 4096;

export type ReviewTokenOptions = {
  /** Defaults to `getEnv().AUTH_SECRET`. */
  secret?: string;
};

export type IssuedReviewToken = {
  token: string;
  /** `exp` as a Date (whole seconds). */
  expiresAt: Date;
  jti: string;
};

export type VerifiedReviewToken = {
  userId: string;
  projectId: string;
  issuedAt: Date;
  expiresAt: Date;
  jti: string;
};

/** Every reason maps to HTTP 401; the reason is for logs and tests only. */
export type ReviewTokenError = {
  reason: "malformed" | "invalid" | "expired" | "wrong_project";
};

const keyCache = new Map<string, Uint8Array>();

/** HKDF-SHA256(secret, salt = empty, info = "pinpoint-review-token-v1"), 32 bytes. */
export function deriveReviewTokenKey(secret: string): Uint8Array {
  let key = keyCache.get(secret);
  if (!key) {
    key = new Uint8Array(hkdfSync("sha256", secret, new Uint8Array(0), REVIEW_TOKEN_HKDF_INFO, 32));
    keyCache.clear(); // At most one secret is in use; never hold old ones.
    keyCache.set(secret, key);
  }
  return key;
}

function secretOf(options: ReviewTokenOptions): string {
  return options.secret ?? getEnv().AUTH_SECRET;
}

const toSeconds = (date: Date): number => Math.floor(date.getTime() / 1000);

export async function issueReviewToken(
  userId: string,
  projectId: string,
  now: Date = new Date(),
  options: ReviewTokenOptions = {},
): Promise<IssuedReviewToken> {
  const iat = toSeconds(now);
  const exp = iat + REVIEW_TOKEN_TTL_SECONDS;
  const jti = randomUUID();
  const token = await new SignJWT({ typ: REVIEW_TOKEN_TYP, pid: projectId })
    .setProtectedHeader({ alg: ALG, typ: "JWT" })
    .setSubject(userId)
    .setIssuedAt(iat)
    .setExpirationTime(exp)
    .setJti(jti)
    .sign(deriveReviewTokenKey(secretOf(options)));
  return { token, expiresAt: new Date(exp * 1000), jti };
}

const BASE64URL = /^[A-Za-z0-9_-]+$/;

/**
 * True when every segment is canonical base64url. Without this, changing the last character of
 * the signature can leave the decoded bytes unchanged (unused trailing bits), so a modified
 * token string would still verify.
 */
function isCanonicalCompactJws(token: string): boolean {
  const parts = token.split(".");
  return (
    parts.length === 3 &&
    parts.every(
      (part) =>
        BASE64URL.test(part) && Buffer.from(part, "base64url").toString("base64url") === part,
    )
  );
}

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value !== "";

const isWholeNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value);

/**
 * Verifies `token` for a request whose path Project ID is `projectIdInPath`. Fails for a wrong
 * `alg`, a bad signature, a wrong `typ`, missing claims, `now >= exp`, or `pid !== projectIdInPath`.
 */
export async function verifyReviewToken(
  token: string,
  projectIdInPath: string,
  now: Date = new Date(),
  options: ReviewTokenOptions = {},
): Promise<Result<VerifiedReviewToken, ReviewTokenError>> {
  if (token.length > MAX_TOKEN_LENGTH || !isCanonicalCompactJws(token)) {
    return { ok: false, error: { reason: "malformed" } };
  }
  let payload: Record<string, unknown>;
  try {
    // exp is checked below against the injected clock; jose's own exp check uses the same
    // clock (`currentDate`), so both agree that the token is expired when now >= exp.
    ({ payload } = await jwtVerify(token, deriveReviewTokenKey(secretOf(options)), {
      algorithms: [ALG],
      currentDate: now,
      clockTolerance: 0,
    }));
  } catch (error) {
    const expired = error instanceof Error && "code" in error && error.code === "ERR_JWT_EXPIRED";
    return { ok: false, error: { reason: expired ? "expired" : "invalid" } };
  }

  const { typ, sub, pid, iat, exp, jti } = payload;
  if (
    typ !== REVIEW_TOKEN_TYP ||
    !isNonEmptyString(sub) ||
    !isNonEmptyString(pid) ||
    !isNonEmptyString(jti) ||
    !isWholeNumber(iat) ||
    !isWholeNumber(exp)
  ) {
    return { ok: false, error: { reason: "invalid" } };
  }
  if (now.getTime() >= exp * 1000) return { ok: false, error: { reason: "expired" } };
  if (pid !== projectIdInPath) return { ok: false, error: { reason: "wrong_project" } };

  return {
    ok: true,
    value: {
      userId: sub,
      projectId: pid,
      issuedAt: new Date(iat * 1000),
      expiresAt: new Date(exp * 1000),
      jti,
    },
  };
}
