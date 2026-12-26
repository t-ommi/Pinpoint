// Opaque list cursors (design "Cursor pagination"; Req 17.4, 17.8, 21.1).
//
// A cursor is `<payload>.<mac>`: `payload` is base64url JSON `{ pid, createdAt, id }` naming the
// last Feedback of the previous page, and `mac` is base64url HMAC-SHA256 over the payload text.
// The key is derived from AUTH_SECRET with HKDF-SHA256 and its own `info`, so it never equals the
// Review_Token or Auth.js keys. `pid` binds the cursor to one Project: a cursor issued for
// another Project, or changed in any character, fails to decode and the API answers 400.
import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import { UuidSchema } from "@pinpoint/shared";
import type { Result } from "@pinpoint/shared";
import { getEnv } from "./env";

export const CURSOR_HKDF_INFO = "pinpoint-cursor-v1";
/** Longer inputs are rejected before any decoding. A real cursor is under 200 characters. */
export const MAX_CURSOR_LENGTH = 512;

/** The position after which the next page starts, in `(createdAt desc, id desc)` order. */
export type CursorPosition = { createdAt: Date; id: string };

export type CursorClaims = CursorPosition & { pid: string };

export type CursorOptions = {
  /** Defaults to `getEnv().AUTH_SECRET`. */
  secret?: string;
};

/** Every reason maps to HTTP 400 naming `cursor`; the reason is for tests only. */
export type CursorError = { reason: "malformed" | "invalid" | "wrong_project" };

const keyCache = new Map<string, Buffer>();

/** HKDF-SHA256(secret, salt = empty, info = "pinpoint-cursor-v1"), 32 bytes. */
export function deriveCursorKey(secret: string): Buffer {
  let key = keyCache.get(secret);
  if (!key) {
    key = Buffer.from(hkdfSync("sha256", secret, new Uint8Array(0), CURSOR_HKDF_INFO, 32));
    keyCache.clear(); // At most one secret is in use; never hold old ones.
    keyCache.set(secret, key);
  }
  return key;
}

const secretOf = (options: CursorOptions): string => options.secret ?? getEnv().AUTH_SECRET;

const mac = (key: Buffer, payload: string): Buffer =>
  createHmac("sha256", key).update(payload, "utf8").digest();

const BASE64URL = /^[A-Za-z0-9_-]+$/;

/** True for canonical base64url only, so every changed character changes the decoded bytes. */
function isCanonicalBase64url(part: string): boolean {
  return BASE64URL.test(part) && Buffer.from(part, "base64url").toString("base64url") === part;
}

export function encodeCursor(claims: CursorClaims, options: CursorOptions = {}): string {
  const payload = Buffer.from(
    JSON.stringify({ pid: claims.pid, createdAt: claims.createdAt.toISOString(), id: claims.id }),
    "utf8",
  ).toString("base64url");
  const signature = mac(deriveCursorKey(secretOf(options)), payload).toString("base64url");
  return `${payload}.${signature}`;
}

/**
 * Decodes a cursor presented for `projectId`. Fails for a malformed string, a bad MAC, bad
 * claims, or a cursor issued for another Project.
 */
export function decodeCursor(
  cursor: string,
  projectId: string,
  options: CursorOptions = {},
): Result<CursorPosition, CursorError> {
  const malformed = { ok: false, error: { reason: "malformed" } } as const;
  if (cursor.length > MAX_CURSOR_LENGTH) return malformed;
  const parts = cursor.split(".");
  if (parts.length !== 2) return malformed;
  const [payload, signature] = parts as [string, string];
  if (!isCanonicalBase64url(payload) || !isCanonicalBase64url(signature)) return malformed;

  const expected = mac(deriveCursorKey(secretOf(options)), payload);
  const given = Buffer.from(signature, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return { ok: false, error: { reason: "invalid" } };
  }

  let claims: unknown;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return { ok: false, error: { reason: "invalid" } };
  }
  if (typeof claims !== "object" || claims === null) {
    return { ok: false, error: { reason: "invalid" } };
  }
  const { pid, createdAt, id } = claims as Record<string, unknown>;
  if (
    typeof pid !== "string" ||
    typeof createdAt !== "string" ||
    typeof id !== "string" ||
    !UuidSchema.safeParse(id).success
  ) {
    return { ok: false, error: { reason: "invalid" } };
  }
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime()) || date.toISOString() !== createdAt) {
    return { ok: false, error: { reason: "invalid" } };
  }
  if (pid !== projectId) return { ok: false, error: { reason: "wrong_project" } };
  return { ok: true, value: { createdAt: date, id } };
}
