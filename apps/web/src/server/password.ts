// Password hashing for the Auth_Service (Req 4.2).
//
// New hashes use argon2id through `@node-rs/argon2` (its default algorithm, the same call the
// seed uses). If the native binding cannot be loaded on the host, hashing falls back to bcrypt
// through the pure-JS `bcryptjs`. Verification picks the algorithm from the stored hash prefix,
// so hashes from either path keep working. Neither the password nor the hash is ever logged,
// and errors from the hashing libraries are not passed on, because they could echo input.
//
// `@node-rs/argon2` is in Next.js's default `serverExternalPackages` list, so the native
// binding is loaded from node_modules at runtime rather than bundled.

import type { hash as argon2Hash, verify as argon2Verify } from "@node-rs/argon2";

/** bcrypt cost factor for the fallback path. */
export const BCRYPT_COST = 12;

export type PasswordHasher = {
  hash: (password: string) => Promise<string>;
  /** True when `password` matches `stored`. False for a mismatch or an unrecognized hash. */
  verify: (stored: string, password: string) => Promise<boolean>;
};

type Argon2 = { hash: typeof argon2Hash; verify: typeof argon2Verify };

let argon2Promise: Promise<Argon2 | null> | undefined;

/** Loads the native argon2 binding once; null when it is unavailable on this host. */
function loadArgon2(): Promise<Argon2 | null> {
  argon2Promise ??= import("@node-rs/argon2").then(
    (mod) => mod,
    () => null,
  );
  return argon2Promise;
}

export function isArgon2Hash(stored: string): boolean {
  return stored.startsWith("$argon2");
}

export function isBcryptHash(stored: string): boolean {
  return /^\$2[aby]\$\d{2}\$/.test(stored);
}

export async function hashPassword(password: string): Promise<string> {
  const argon2 = await loadArgon2();
  // `hash` defaults to argon2id with the library's recommended memory and time costs.
  if (argon2 !== null) return argon2.hash(password);
  const bcrypt = await import("bcryptjs");
  return bcrypt.hash(password, BCRYPT_COST);
}

export async function verifyPassword(stored: string, password: string): Promise<boolean> {
  try {
    if (isArgon2Hash(stored)) {
      const argon2 = await loadArgon2();
      if (argon2 === null) return false;
      return await argon2.verify(stored, password);
    }
    if (isBcryptHash(stored)) {
      const bcrypt = await import("bcryptjs");
      return await bcrypt.compare(password, stored);
    }
    return false;
  } catch {
    // A malformed stored hash counts as a mismatch; the library error is dropped unlogged.
    return false;
  }
}

export const defaultPasswordHasher: PasswordHasher = { hash: hashPassword, verify: verifyPassword };
