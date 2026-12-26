import { describe, expect, it } from "vitest";
import type { AuthUser } from "../auth-core";
import { accountRoute } from "./account";
import type { AccountStore } from "./account";

const appUrl = "https://app.example.test";

function setup(sessionUserId: string | null = "user-1") {
  const users = new Map<string, AuthUser>([
    ["user-1", { id: "user-1", name: "Ann", email: "ann@example.test" }],
  ]);
  const store: AccountStore = {
    updateName: async (userId, name) => {
      const user = users.get(userId);
      if (!user) return null;
      const updated = { ...user, name };
      users.set(userId, updated);
      return updated;
    },
  };
  const PATCH = accountRoute(store, {
    appUrl: () => appUrl,
    sessionUserId: async () => sessionUserId,
    logError: () => undefined,
  });
  return { PATCH, users };
}

function patch(body: unknown, origin: string | null = appUrl): Request {
  const headers = new Headers({ "content-type": "application/json" });
  if (origin !== null) headers.set("origin", origin);
  return new Request(`${appUrl}/api/account`, {
    method: "PATCH",
    headers,
    body: JSON.stringify(body),
  });
}

describe("PATCH /api/account", () => {
  it("saves the trimmed name and returns the updated User", async () => {
    const { PATCH, users } = setup();
    const res = await PATCH(patch({ name: "  Ann Lee  " }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      user: { id: "user-1", name: "Ann Lee", email: "ann@example.test" },
    });
    expect(users.get("user-1")?.name).toBe("Ann Lee");
  });

  it.each(["", "   ", "x".repeat(101)])(
    "rejects the name %j beside the name field and keeps the stored name",
    async (name) => {
      const { PATCH, users } = setup();
      const res = await PATCH(patch({ name }));
      expect(res.status).toBe(400);
      const { error } = (await res.json()) as { error: { code: string; fields: string[] } };
      expect(error.code).toBe("validation_failed");
      expect(error.fields).toEqual(["name"]);
      expect(users.get("user-1")?.name).toBe("Ann");
    },
  );

  it("accepts exactly 100 characters", async () => {
    const { PATCH } = setup();
    expect((await PATCH(patch({ name: "y".repeat(100) }))).status).toBe(200);
  });

  it("requires a Session", async () => {
    const { PATCH, users } = setup(null);
    expect((await PATCH(patch({ name: "Mallory" }))).status).toBe(401);
    expect(users.get("user-1")?.name).toBe("Ann");
  });

  it("ignores the Session cookie on a cross-origin request", async () => {
    const { PATCH, users } = setup();
    expect((await PATCH(patch({ name: "Mallory" }, "https://evil.test"))).status).toBe(401);
    expect(users.get("user-1")?.name).toBe("Ann");
  });

  it("treats a deleted User as unauthenticated", async () => {
    const { PATCH } = setup("user-gone");
    expect((await PATCH(patch({ name: "Ghost" }))).status).toBe(401);
  });
});
