// Auth_Service behavior across modules (Req 4.2, 4.3, 4.5): real password hashing, no plaintext
// password in any log line, error or response, identical sign-in failures through the real
// Auth.js handlers, and one generic duplicate-registration error for every email spelling.
import { inspect } from "node:util";
import NextAuth from "next-auth";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import { authorizeCredentials, registerUser } from "./auth-core";
import type { AuthStore, AuthUser, SessionRow } from "./auth-core";
import { buildAuthConfig } from "./auth";
import { RegistrationFailed } from "./errors";
import { defaultPasswordHasher } from "./password";
import type { PasswordHasher } from "./password";
import { registerRoute } from "./routes/auth";

const appUrl = "http://localhost:3000";
const PASSWORD = "Plaintext-Secret-4242";

function memoryStore() {
  const users = new Map<string, AuthUser & { passwordHash: string }>();
  const sessions = new Map<string, SessionRow>();
  const store: AuthStore = {
    findUserByEmail: async (email) => [...users.values()].find((u) => u.email === email) ?? null,
    findUserById: async (id) => {
      const u = users.get(id);
      return u ? { id: u.id, name: u.name, email: u.email } : null;
    },
    createUser: async (data) => {
      if ([...users.values()].some((u) => u.email === data.email)) {
        throw Object.assign(new Error("Unique constraint failed on the fields: (`email`)"), {
          code: "P2002",
        });
      }
      const user = { id: `user-${users.size + 1}`, ...data };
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

/** Real argon2id hashing, with a count of verify calls. */
function countingHasher() {
  const calls = { verify: 0 };
  const hasher: PasswordHasher = {
    hash: defaultPasswordHasher.hash,
    verify: async (stored, password) => {
      calls.verify += 1;
      return defaultPasswordHasher.verify(stored, password);
    },
  };
  return { hasher, calls };
}

// Every console method a library or our code could log through.
const CONSOLE_METHODS = ["log", "info", "warn", "error", "debug", "trace"] as const;
let consoleSpies: MockInstance[] = [];

beforeEach(() => {
  consoleSpies = CONSOLE_METHODS.map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
});
afterEach(() => {
  for (const spy of consoleSpies) spy.mockRestore();
  vi.unstubAllEnvs();
});

/** Everything written to the console so far, with errors expanded (message, stack, cause). */
function consoleText(): string {
  return consoleSpies
    .flatMap((spy) => spy.mock.calls.flat())
    .map((arg) => inspect(arg, { depth: Infinity, showHidden: true }))
    .join("\n");
}

function registerRequest(body: unknown): Request {
  return new Request(`${appUrl}/api/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: appUrl },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("password hashing through registration and sign-in (Req 4.2)", () => {
  it("stores an argon2id hash that differs from the password and signs in with it", async () => {
    const { store, users } = memoryStore();
    await registerUser({ name: "Ann", email: "ann@example.test", password: PASSWORD }, store);
    const stored = users.get("user-1")?.passwordHash ?? "";
    expect(stored).not.toBe(PASSWORD);
    expect(stored).not.toContain(PASSWORD);
    expect(stored.startsWith("$argon2id$")).toBe(true);
    // Salted: hashing the same password again gives a different string.
    expect(await defaultPasswordHasher.hash(PASSWORD)).not.toBe(stored);

    const user = await authorizeCredentials(
      { email: "ann@example.test", password: PASSWORD },
      store,
    );
    expect(user).toEqual({ id: "user-1", name: "Ann", email: "ann@example.test" });
    expect(JSON.stringify(user)).not.toContain(stored);
  });
});

describe("the plaintext password never reaches logs, errors or responses (Req 4.2)", () => {
  it("on success, duplicate, validation failure and unexpected errors of registration", async () => {
    const { store } = memoryStore();
    const failing: AuthStore = {
      ...store,
      createUser: async () => {
        throw new Error("connection to the database was lost");
      },
    };
    const signInFails = async () => {
      throw new Error("sign-in failed");
    };
    // No `logError` override: the default logger (console.error) is under test.
    const deps = { appUrl: () => appUrl };
    const ok = registerRoute({ store, signInWithPassword: async () => {} }, deps);
    const broken = registerRoute({ store: failing, signInWithPassword: async () => {} }, deps);
    const noSignIn = registerRoute(
      { store: memoryStore().store, signInWithPassword: signInFails },
      deps,
    );

    const valid = { name: "Ann", email: "ann@example.test", password: PASSWORD };
    const cases: [Response, number][] = [
      [await ok(registerRequest(valid)), 201],
      [await ok(registerRequest(valid)), 400],
      [await ok(registerRequest({ ...valid, name: "" })), 400],
      [await ok(registerRequest({ ...valid, password: `${PASSWORD}${"x".repeat(128)}` })), 400],
      [await ok(registerRequest(`{"password":"${PASSWORD}",`)), 400],
      [await broken(registerRequest(valid)), 500],
      [await noSignIn(registerRequest(valid)), 500],
    ];
    for (const [res, status] of cases) {
      expect(res.status).toBe(status);
      const text = await res.text();
      expect(text).not.toContain(PASSWORD);
      expect(text).not.toContain("$argon2");
      expect([...res.headers.values()].join("\n")).not.toContain(PASSWORD);
    }
    // The two 500s were logged, without the password.
    const logged = consoleText();
    expect(logged).toContain("connection to the database was lost");
    expect(logged).toContain("sign-in failed");
    expect(logged).not.toContain(PASSWORD);
  });

  it("in the duplicate-registration error itself", async () => {
    const { store } = memoryStore();
    const input = { name: "Ann", email: "ann@example.test", password: PASSWORD };
    await registerUser(input, store);
    const err: unknown = await registerUser(input, store).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RegistrationFailed);
    expect(inspect(err, { depth: Infinity, showHidden: true })).not.toContain(PASSWORD);
  });

  it("on every sign-in failure path", async () => {
    const { store } = memoryStore();
    await registerUser(
      { name: "Ann", email: "ann@example.test", password: "other-password" },
      store,
    );
    for (const raw of [
      { email: "bob@example.test", password: PASSWORD },
      { email: "ann@example.test", password: PASSWORD },
      { email: "not-an-email", password: PASSWORD },
      { email: "ann@example.test", password: PASSWORD.repeat(20) },
    ]) {
      expect(await authorizeCredentials(raw, store)).toBeNull();
    }
    expect(consoleText()).not.toContain(PASSWORD);
  });
});

describe("unknown email and wrong password are indistinguishable (Req 4.5)", () => {
  it("authorizeCredentials returns null after exactly one hash verification in both cases", async () => {
    const { store } = memoryStore();
    const { hasher, calls } = countingHasher();
    await registerUser(
      { name: "Ann", email: "ann@example.test", password: PASSWORD },
      store,
      hasher,
    );

    const unknown = await authorizeCredentials(
      { email: "nobody@example.test", password: PASSWORD },
      store,
      hasher,
    );
    const unknownCalls = calls.verify;
    const wrong = await authorizeCredentials(
      { email: "ann@example.test", password: "wrong-password" },
      store,
      hasher,
    );
    expect(unknown).toBeNull();
    expect(wrong).toBeNull();
    expect(unknownCalls).toBe(1);
    expect(calls.verify - unknownCalls).toBe(1);
  });

  it("the Auth.js credentials callback gives byte-identical responses", async () => {
    vi.stubEnv("APP_URL", appUrl);
    vi.stubEnv("DATABASE_URL", "postgresql://unused");
    vi.stubEnv("DIRECT_URL", "postgresql://unused");
    vi.stubEnv("AUTH_SECRET", "test-secret-that-is-long-enough-for-jwe-0123456789");
    const { store, sessions } = memoryStore();
    await registerUser({ name: "Ann", email: "ann@example.test", password: PASSWORD }, store);
    const { handlers } = NextAuth(buildAuthConfig(store));

    const csrfRes = await handlers.GET(new Request(`${appUrl}/api/auth/csrf`) as never);
    const { csrfToken } = (await csrfRes.json()) as { csrfToken: string };
    const cookie = csrfRes.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");

    async function signIn(email: string, password: string) {
      const res = await handlers.POST(
        new Request(`${appUrl}/api/auth/callback/credentials`, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded", cookie, origin: appUrl },
          body: new URLSearchParams({ email, password, csrfToken, callbackUrl: "/projects" }),
        }) as never,
      );
      return {
        status: res.status,
        location: res.headers.get("location"),
        setCookie: res.headers.getSetCookie(),
        body: await res.text(),
      };
    }

    const unknown = await signIn("nobody@example.test", PASSWORD);
    const wrong = await signIn("ann@example.test", "wrong-password");
    expect(wrong).toEqual(unknown);
    expect(unknown.location).toContain("/login");
    expect(unknown.setCookie.some((c) => c.includes("session-token"))).toBe(false);
    expect(sessions.size).toBe(0);
    expect(JSON.stringify(unknown)).not.toContain(PASSWORD);
    // Auth.js logs the failed sign-in; the log names neither the email nor the password.
    const logged = consoleText();
    expect(logged).toContain("CredentialsSignin");
    expect(logged).not.toContain(PASSWORD);
    expect(logged).not.toContain("wrong-password");

    // Control: the right password does start a Session.
    const ok = await signIn("ann@example.test", PASSWORD);
    expect(ok.setCookie.some((c) => c.includes("session-token"))).toBe(true);
    expect(sessions.size).toBe(1);
  });
});

describe("duplicate registration (Req 4.3, 4.8)", () => {
  it("gives one generic body for every spelling of a taken email", async () => {
    const { store, users } = memoryStore();
    const signIns: string[] = [];
    const POST = registerRoute(
      { store, signInWithPassword: async (email) => void signIns.push(email) },
      { appUrl: () => appUrl },
    );
    const first = await POST(
      registerRequest({ name: "Ann", email: "ann@example.test", password: PASSWORD }),
    );
    expect(first.status).toBe(201);

    const bodies: string[] = [];
    for (const email of [
      "ann@example.test",
      "ANN@EXAMPLE.TEST",
      "  Ann@Example.Test  ",
      "\tann@example.TEST\n",
    ]) {
      const res = await POST(registerRequest({ name: "Other", email, password: "another-pass" }));
      expect(res.status).toBe(400);
      bodies.push(await res.text());
    }
    expect(new Set(bodies).size).toBe(1);
    expect(JSON.parse(bodies[0] ?? "")).toEqual({
      error: {
        code: "registration_failed",
        message: new RegistrationFailed().publicMessage,
      },
    });
    expect(bodies[0]).not.toContain("ann@example.test");
    expect(users.size).toBe(1);
    expect(signIns).toEqual(["ann@example.test"]);
  });
});
