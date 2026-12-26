// Auth_Service logic without the Auth.js runtime (design "Dashboard sessions"; Req 4.1 to 4.6,
// 4.8, 4.12).
//
// Auth.js Credentials only works with the `jwt` session strategy, and a JWT alone cannot be
// revoked. Each sign-in therefore also writes a `Session` row whose `sessionToken` is a random
// `sid` that is put into the JWT. Sign-out deletes the row, and `resolveCurrentUser` treats a
// missing, expired or foreign row as unauthenticated. The row's `expires` is fixed at sign-in
// time, so the 30-day limit holds even though Auth.js re-issues the cookie as it is used.
//
// `auth.ts` wires these functions into NextAuth with the Prisma store below. Tests pass an
// in-memory store, so nothing here imports next-auth or opens a database pool.
import { randomBytes } from "node:crypto";
import { EmailSchema, LIMITS } from "@pinpoint/shared";
import type { RegisterInput } from "@pinpoint/shared";
import { z } from "zod";
import { appDb } from "./db-source";
import type { DbSource } from "./db-source";
import { RegistrationFailed } from "./errors";
import { defaultPasswordHasher } from "./password";
import type { PasswordHasher } from "./password";
import { isUniqueViolation } from "./services/feedback";

/** Session lifetime: 30 days, in seconds (Req 4.4). Used for the JWT and the Session row. */
export const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

export type AuthUser = { id: string; name: string; email: string };

export type SessionRow = { userId: string; expires: Date };

/** Every database access the Auth_Service makes. */
export type AuthStore = {
  findUserByEmail: (email: string) => Promise<(AuthUser & { passwordHash: string }) | null>;
  findUserById: (id: string) => Promise<AuthUser | null>;
  /** Throws a Prisma `P2002` error when the email is taken. */
  createUser: (data: { name: string; email: string; passwordHash: string }) => Promise<AuthUser>;
  createSession: (row: SessionRow & { sessionToken: string }) => Promise<void>;
  findSession: (sessionToken: string) => Promise<SessionRow | null>;
  /** Deletes the row if it exists; a second sign-out is a no-op. */
  deleteSession: (sessionToken: string) => Promise<void>;
};

// ---------------------------------------------------------------------------------------------
// Sign-in

/**
 * Sign-in form fields. The email is normalized (Req 4.8). Length checks only bound the work;
 * any parse failure gives the same `null` as a wrong password (Req 4.5).
 */
const SignInCredentials = z.object({
  email: EmailSchema,
  password: z.string().min(1).max(LIMITS.password.max),
});

let dummyHash: Promise<string> | undefined;

/**
 * Returns the User for a matching email and password, otherwise null. Unknown email, wrong
 * password and malformed input all return the same null, and an unknown email still runs one
 * hash verification, so the response does not reveal which case happened (Req 4.5).
 */
export async function authorizeCredentials(
  raw: unknown,
  store: AuthStore,
  hasher: PasswordHasher = defaultPasswordHasher,
): Promise<AuthUser | null> {
  const parsed = SignInCredentials.safeParse(raw);
  if (!parsed.success) return null;
  const { email, password } = parsed.data;
  const user = await store.findUserByEmail(email);
  if (user === null) {
    dummyHash ??= hasher.hash("pinpoint-timing-equalizer");
    await hasher.verify(await dummyHash, password);
    return null;
  }
  if (!(await hasher.verify(user.passwordHash, password))) return null;
  return { id: user.id, name: user.name, email: user.email };
}

// ---------------------------------------------------------------------------------------------
// Session rows

/** 256 random bits, base64url. Stored as `Session.sessionToken` and carried as the JWT `sid`. */
export function newSid(): string {
  return randomBytes(32).toString("base64url");
}

/** Writes the revocation row for a new sign-in and returns its `sid` (Req 4.4). */
export async function startSession(
  userId: string,
  now: Date,
  store: AuthStore,
  sid: string = newSid(),
): Promise<{ sid: string; expires: Date }> {
  const expires = new Date(now.getTime() + SESSION_MAX_AGE_SECONDS * 1000);
  await store.createSession({ sessionToken: sid, userId, expires });
  return { sid, expires };
}

/** Deletes the row for `sid`, ending the Session (Req 4.6). */
export async function endSession(sid: unknown, store: AuthStore): Promise<void> {
  if (typeof sid !== "string" || sid === "") return;
  await store.deleteSession(sid);
}

/** A Session row is active when it exists, belongs to `userId` and has not expired. */
export function sessionIsActive(row: SessionRow | null, userId: string, now: Date): boolean {
  return row !== null && row.userId === userId && row.expires.getTime() > now.getTime();
}

/**
 * The signed-in User for decoded JWT claims, or null when the claims are missing, the Session
 * row is gone (signed out), expired, or belongs to another User (Req 4.12).
 */
export async function resolveCurrentUser(
  claims: { userId?: unknown; sid?: unknown } | null,
  now: Date,
  store: AuthStore,
): Promise<AuthUser | null> {
  if (claims === null) return null;
  const { userId, sid } = claims;
  if (typeof userId !== "string" || typeof sid !== "string" || userId === "" || sid === "") {
    return null;
  }
  if (!sessionIsActive(await store.findSession(sid), userId, now)) return null;
  return store.findUserById(userId);
}

// ---------------------------------------------------------------------------------------------
// Registration

/**
 * Creates the User with a hashed password (Req 4.1, 4.2). The email in `input` is already
 * normalized by `EmailSchema` (Req 4.8). A duplicate is detected by the unique index (`P2002`),
 * so two concurrent registrations for one email cannot both succeed (Req 4.3).
 */
export async function registerUser(
  input: RegisterInput,
  store: AuthStore,
  hasher: PasswordHasher = defaultPasswordHasher,
): Promise<AuthUser> {
  const passwordHash = await hasher.hash(input.password);
  try {
    return await store.createUser({ name: input.name, email: input.email, passwordHash });
  } catch (err) {
    if (isUniqueViolation(err)) throw new RegistrationFailed();
    throw err;
  }
}

// ---------------------------------------------------------------------------------------------
// Prisma store

const userSelect = { id: true, name: true, email: true } as const;

/** The Prisma store on the client from `db`; database tests pass a test client. */
export function createPrismaAuthStore(db: DbSource): AuthStore {
  return {
    findUserByEmail: async (email) =>
      (await db()).user.findUnique({
        where: { email },
        select: { ...userSelect, passwordHash: true },
      }),
    findUserById: async (id) => (await db()).user.findUnique({ where: { id }, select: userSelect }),
    createUser: async (data) => (await db()).user.create({ data, select: userSelect }),
    createSession: async (row) => {
      await (await db()).session.create({ data: row });
    },
    findSession: async (sessionToken) =>
      (await db()).session.findUnique({
        where: { sessionToken },
        select: { userId: true, expires: true },
      }),
    deleteSession: async (sessionToken) => {
      await (await db()).session.deleteMany({ where: { sessionToken } });
    },
  };
}

export const prismaAuthStore: AuthStore = createPrismaAuthStore(appDb);
