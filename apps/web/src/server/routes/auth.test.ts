import { describe, expect, it } from "vitest";
import type { AuthStore, AuthUser } from "../auth-core";
import type { PasswordHasher } from "../password";
import { registerRoute } from "./auth";

const appUrl = "https://app.example.test";
const hasher: PasswordHasher = {
  hash: async (pw) => `h:${pw}`,
  verify: async (stored, pw) => stored === `h:${pw}`,
};

function setup() {
  const users: (AuthUser & { passwordHash: string })[] = [];
  const signIns: string[] = [];
  const logged: unknown[] = [];
  const store = {
    createUser: async (data: { name: string; email: string; passwordHash: string }) => {
      if (users.some((u) => u.email === data.email)) {
        throw Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
      }
      const user = { id: `user-${users.length + 1}`, ...data };
      users.push(user);
      return { id: user.id, name: user.name, email: user.email };
    },
  } as Partial<AuthStore> as AuthStore;
  const POST = registerRoute(
    { store, hasher, signInWithPassword: async (email) => void signIns.push(email) },
    { appUrl: () => appUrl, logError: (_id, err) => logged.push(err) },
  );
  return { POST, users, signIns, logged };
}

function post(body: unknown, origin: string | null = appUrl): Request {
  const headers = new Headers({ "content-type": "application/json" });
  if (origin !== null) headers.set("origin", origin);
  return new Request(`${appUrl}/api/auth/register`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

describe("POST /api/auth/register", () => {
  it("creates the user with a normalized email, signs in and points to /projects", async () => {
    const { POST, users, signIns } = setup();
    const res = await POST(
      post({ name: " Ann ", email: " Ann@Example.TEST ", password: "pw-123456" }),
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toEqual({
      user: { id: "user-1", name: "Ann", email: "ann@example.test" },
      redirectTo: "/projects",
    });
    expect(JSON.stringify(body)).not.toContain("pw-123456");
    expect(users[0]?.passwordHash).toBe("h:pw-123456");
    expect(signIns).toEqual(["ann@example.test"]);
  });

  it("rejects a duplicate email with the generic error and no sign-in", async () => {
    const { POST, users, signIns } = setup();
    await POST(post({ name: "Ann", email: "ann@example.test", password: "pw-123456" }));
    const res = await POST(
      post({ name: "Other", email: "ANN@example.test", password: "pw-654321" }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: {
        code: "registration_failed",
        message: "We could not create an account with these details.",
      },
    });
    expect(users).toHaveLength(1);
    expect(signIns).toHaveLength(1);
  });

  it("reports each invalid field and creates no user", async () => {
    const { POST, users } = setup();
    const res = await POST(post({ name: "", email: "no-at-sign", password: "short" }));
    expect(res.status).toBe(400);
    const { error } = (await res.json()) as { error: { fields: string[] } };
    expect(error.fields.sort()).toEqual(["email", "name", "password"]);
    expect(users).toHaveLength(0);
  });

  it("refuses a cross-origin registration", async () => {
    const { POST, users } = setup();
    const res = await POST(
      post({ name: "Ann", email: "ann@example.test", password: "pw-123456" }, "https://evil.test"),
    );
    expect(res.status).toBe(403);
    expect(users).toHaveLength(0);
  });
});
