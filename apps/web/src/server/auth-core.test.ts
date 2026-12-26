import { describe, expect, it } from "vitest";
import {
  SESSION_MAX_AGE_SECONDS,
  authorizeCredentials,
  endSession,
  registerUser,
  resolveCurrentUser,
  startSession,
} from "./auth-core";
import type { AuthStore, AuthUser, SessionRow } from "./auth-core";
import { RegistrationFailed } from "./errors";
import type { PasswordHasher } from "./password";

// A reversible stand-in keeps these tests fast; real hashing is covered in password.test.ts.
const hasher: PasswordHasher = {
  hash: async (pw) => `h:${pw}`,
  verify: async (stored, pw) => stored === `h:${pw}`,
};

function memoryStore() {
  const users = new Map<string, AuthUser & { passwordHash: string }>();
  const sessions = new Map<string, SessionRow>();
  let nextId = 1;
  const store: AuthStore = {
    findUserByEmail: async (email) => [...users.values()].find((u) => u.email === email) ?? null,
    findUserById: async (id) => {
      const u = users.get(id);
      return u ? { id: u.id, name: u.name, email: u.email } : null;
    },
    createUser: async (data) => {
      if ([...users.values()].some((u) => u.email === data.email)) {
        throw Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
      }
      const user = { id: `user-${nextId++}`, ...data };
      users.set(user.id, user);
      return { id: user.id, name: user.name, email: user.email };
    },
    createSession: async ({ sessionToken, ...row }) => {
      sessions.set(sessionToken, row);
    },
    findSession: async (token) => sessions.get(token) ?? null,
    deleteSession: async (token) => {
      sessions.delete(token);
    },
  };
  return { store, users, sessions };
}

const now = new Date("2026-12-26T12:00:00Z");

describe("registerUser", () => {
  it("stores the hash, never the password", async () => {
    const { store, users } = memoryStore();
    const user = await registerUser(
      { name: "Ann", email: "ann@example.test", password: "secret-pass" },
      store,
      hasher,
    );
    expect(user).toEqual({ id: "user-1", name: "Ann", email: "ann@example.test" });
    expect(users.get("user-1")?.passwordHash).toBe("h:secret-pass");
  });

  it("maps a duplicate email (P2002) to the generic registration error", async () => {
    const { store, users } = memoryStore();
    const input = { name: "Ann", email: "ann@example.test", password: "secret-pass" };
    await registerUser(input, store, hasher);
    await expect(registerUser(input, store, hasher)).rejects.toBeInstanceOf(RegistrationFailed);
    expect(users.size).toBe(1);
  });
});

describe("authorizeCredentials", () => {
  it("normalizes the email and returns the user for a matching password", async () => {
    const { store } = memoryStore();
    await registerUser(
      { name: "Ann", email: "ann@example.test", password: "pw-123456" },
      store,
      hasher,
    );
    const user = await authorizeCredentials(
      { email: "  ANN@Example.test ", password: "pw-123456" },
      store,
      hasher,
    );
    expect(user).toEqual({ id: "user-1", name: "Ann", email: "ann@example.test" });
  });

  it("returns null for unknown email, wrong password and malformed input", async () => {
    const { store } = memoryStore();
    await registerUser(
      { name: "Ann", email: "ann@example.test", password: "pw-123456" },
      store,
      hasher,
    );
    for (const raw of [
      { email: "bob@example.test", password: "pw-123456" },
      { email: "ann@example.test", password: "wrong-pass" },
      { email: "not-an-email", password: "pw-123456" },
      undefined,
    ]) {
      expect(await authorizeCredentials(raw, store, hasher)).toBeNull();
    }
  });
});

describe("Session rows", () => {
  it("is active until sign-out deletes the row", async () => {
    const { store } = memoryStore();
    const user = await registerUser(
      { name: "Ann", email: "ann@example.test", password: "pw-123456" },
      store,
      hasher,
    );
    const { sid, expires } = await startSession(user.id, now, store);
    expect(expires.getTime() - now.getTime()).toBe(SESSION_MAX_AGE_SECONDS * 1000);
    expect(await resolveCurrentUser({ userId: user.id, sid }, now, store)).toEqual(user);

    await endSession(sid, store);
    expect(await resolveCurrentUser({ userId: user.id, sid }, now, store)).toBeNull();
  });

  it("is inactive after 30 days, for another user's sid, or without claims", async () => {
    const { store } = memoryStore();
    const user = await registerUser(
      { name: "Ann", email: "ann@example.test", password: "pw-123456" },
      store,
      hasher,
    );
    const { sid, expires } = await startSession(user.id, now, store);
    expect(await resolveCurrentUser({ userId: user.id, sid }, expires, store)).toBeNull();
    expect(await resolveCurrentUser({ userId: "user-2", sid }, now, store)).toBeNull();
    expect(await resolveCurrentUser({ userId: user.id }, now, store)).toBeNull();
    expect(await resolveCurrentUser(null, now, store)).toBeNull();
  });
});
