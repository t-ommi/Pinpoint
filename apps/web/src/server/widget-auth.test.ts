// Unit tests for the `/widget-auth` popup decision (Req 8.8, 8.9).
import { describe, expect, it } from "vitest";
import type { WidgetAuthDeps, WidgetAuthProject } from "./widget-auth";
import { decideWidgetAuth } from "./widget-auth";

const userId = "11111111-1111-4111-8111-111111111111";
const projectId = "22222222-2222-4222-8222-222222222222";
const site = "https://site.example.test";

function deps(
  opts: { member?: boolean; project?: Partial<WidgetAuthProject> } = {},
): WidgetAuthDeps {
  const project: WidgetAuthProject = {
    baseUrl: `${site}/`,
    allowedOrigins: [site, "http://localhost:5173"],
    archivedAt: null,
    ...opts.project,
  };
  return {
    readMembership: async (pid, uid) =>
      (opts.member ?? true) && pid === projectId && uid === userId
        ? { role: "REVIEWER", project: { id: projectId, archivedAt: project.archivedAt } }
        : null,
    readProject: async (pid) => (pid === projectId ? project : null),
  };
}

describe("decideWidgetAuth", () => {
  it("allows an Allowed_Origins entry and returns the normalized target origin", async () => {
    expect(await decideWidgetAuth(userId, projectId, "HTTP://LOCALHOST:5173", deps())).toEqual({
      kind: "ok",
      projectId,
      targetOrigin: "http://localhost:5173",
    });
  });

  it("refuses an origin that is not allowed for the Project (Req 8.9)", async () => {
    const decision = await decideWidgetAuth(userId, projectId, "https://evil.example.test", deps());
    expect(decision).toEqual({ kind: "origin_not_allowed" });
  });

  it("gives not_found to a non-member before looking at origins", async () => {
    const decision = await decideWidgetAuth(
      userId,
      projectId,
      "https://evil.example.test",
      deps({ member: false }),
    );
    expect(decision).toEqual({ kind: "not_found" });
  });

  it.each([
    ["missing origin", projectId, undefined],
    ["origin with a path", projectId, `${site}/page`],
    ["wildcard", projectId, "*"],
    ["non-UUID project", "abc", site],
  ])("rejects %s as an invalid request", async (_label, pid, origin) => {
    expect(await decideWidgetAuth(userId, pid, origin, deps())).toEqual({
      kind: "invalid_request",
    });
  });

  it("reports an archived Project", async () => {
    const decision = await decideWidgetAuth(
      userId,
      projectId,
      site,
      deps({ project: { archivedAt: new Date() } }),
    );
    expect(decision).toEqual({ kind: "archived" });
  });
});
