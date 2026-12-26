// Unit tests for the Project routes and services/projects.ts (Req 5.1 to 5.8, 5.10). Requests
// run through the real `defineRoute` pipeline with a Session principal; Projects and Memberships
// come from an in-memory repository.
import { describe, expect, it } from "vitest";
import { memoryProjectRepo } from "../../../test/helpers/project-repo";
import type { RouteDeps } from "../http";
import { createProject, listProjects } from "../services/projects";
import type { ProjectDTO } from "../services/projects";
import { projectArchiveRoute, projectCollectionRoutes, projectSettingsRoute } from "./projects";

const appUrl = "https://app.example.test";
const owner = "11111111-1111-4111-8111-111111111111";
const member = "33333333-3333-4333-8333-333333333333";
const outsider = "44444444-4444-4444-8444-444444444444";
const now = new Date("2026-01-01T00:00:00Z");

function setup() {
  const repo = memoryProjectRepo(() => now);
  let user: string | null = owner;
  const logged: unknown[] = [];
  const deps: Partial<RouteDeps> = {
    now: () => now,
    appUrl: () => appUrl,
    sessionUserId: async () => user,
    readMembership: repo.readMembership,
    logError: (_id, err) => logged.push(err),
  };
  return {
    repo,
    logged,
    signIn: (id: string | null) => {
      user = id;
    },
    collection: projectCollectionRoutes(repo, deps),
    settings: projectSettingsRoute(repo, deps),
    archive: projectArchiveRoute(repo, deps),
  };
}

type Setup = ReturnType<typeof setup>;

function request(path: string, method: string, body?: unknown, origin = appUrl) {
  return new Request(`${appUrl}${path}`, {
    method,
    headers: { origin, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function create(s: Setup, body: unknown = { name: "Site", baseUrl: "https://Site.test/" }) {
  return s.collection.POST(request("/api/projects", "POST", body));
}

async function created(s: Setup, name = "Site"): Promise<ProjectDTO> {
  const res = await create(s, { name, baseUrl: "https://site.test/home" });
  expect(res.status).toBe(201);
  return (await res.json()) as ProjectDTO;
}

const ctx = (projectId: string) => ({ params: Promise.resolve({ projectId }) });

async function errorOf(res: Response) {
  return ((await res.json()) as { error: { code: string; fields?: string[] } }).error;
}

describe("POST /api/projects", () => {
  it("creates the Project and an Owner Membership, with the Base_URL origin allowed", async () => {
    const s = setup();
    const res = await create(s, {
      name: "  Marketing site ",
      baseUrl: "HTTPS://WWW.Site.test:443/a?b",
    });
    expect(res.status).toBe(201);
    const dto = (await res.json()) as ProjectDTO;
    expect(dto).toMatchObject({
      name: "Marketing site",
      baseUrl: "HTTPS://WWW.Site.test:443/a?b",
      allowedOrigins: ["https://www.site.test"],
      archivedAt: null,
      createdAt: now.toISOString(),
      role: "Owner",
    });
    expect(s.repo.projects).toHaveLength(1);
    expect(s.repo.memberships).toEqual([{ projectId: dto.id, userId: owner, role: "OWNER" }]);
    expect(s.repo.transactions).toBe(1);
  });

  it("keeps a non-default port in the initial origin", async () => {
    const s = setup();
    const dto = (await (
      await create(s, { name: "Dev", baseUrl: "http://localhost:3000/" })
    ).json()) as ProjectDTO;
    expect(dto.allowedOrigins).toEqual(["http://localhost:3000"]);
  });

  it.each([
    ["an empty name", { name: "   ", baseUrl: "https://site.test" }, ["name"]],
    ["a 101-character name", { name: "x".repeat(101), baseUrl: "https://site.test" }, ["name"]],
    ["a relative Base_URL", { name: "Site", baseUrl: "/home" }, ["baseUrl"]],
    ["an ftp Base_URL", { name: "Site", baseUrl: "ftp://site.test/" }, ["baseUrl"]],
    [
      "a Base_URL over 2,048 characters",
      { name: "Site", baseUrl: `https://site.test/${"a".repeat(2048)}` },
      ["baseUrl"],
    ],
    ["both fields invalid", { name: "", baseUrl: "nope" }, ["name", "baseUrl"]],
  ])("rejects %s with 400 naming the field and saves nothing", async (_n, body, fields) => {
    const s = setup();
    const res = await create(s, body);
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toMatchObject({ code: "validation_failed", fields });
    expect(s.repo.transactions).toBe(0);
    expect(s.repo.projects).toHaveLength(0);
  });

  it("saves neither row when the Membership insert fails (Req 5.10)", async () => {
    const s = setup();
    s.repo.membershipFailure = new Error("connection reset: secret detail");
    const res = await create(s);
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      error: {
        code: "project_not_created",
        message: "The project was not created. Please try again.",
      },
    });
    expect(text).not.toContain("secret detail");
    expect(s.repo.projects).toHaveLength(0);
    expect(s.repo.memberships).toHaveLength(0);
    expect(s.logged).toHaveLength(1);
  });

  it("returns 401 without a Session", async () => {
    const s = setup();
    s.signIn(null);
    expect((await create(s)).status).toBe(401);
    expect(s.repo.transactions).toBe(0);
  });

  it("ignores the Session on a cross-origin request", async () => {
    const s = setup();
    const res = await s.collection.POST(
      request(
        "/api/projects",
        "POST",
        { name: "Site", baseUrl: "https://site.test" },
        "https://evil.test",
      ),
    );
    expect(res.status).toBe(401);
    expect(s.repo.projects).toHaveLength(0);
  });
});

describe("GET /api/projects", () => {
  it("lists the User's active Projects by case-insensitive name, archived ones only on request", async () => {
    const s = setup();
    const b = await created(s, "beta");
    const a = await created(s, "Alpha");
    const c = await created(s, "Charlie");
    await s.archive(request(`/api/projects/${c.id}/archive`, "POST"), ctx(c.id));
    s.signIn(outsider);
    await created(s, "Not mine");
    s.signIn(owner);

    const active = await s.collection.GET(request("/api/projects", "GET"));
    expect(active.status).toBe(200);
    const { items } = (await active.json()) as { items: ProjectDTO[] };
    expect(items.map((p) => p.id)).toEqual([a.id, b.id]);

    const archived = await s.collection.GET(request("/api/projects?archived=true", "GET"));
    const archivedItems = ((await archived.json()) as { items: ProjectDTO[] }).items;
    expect(archivedItems.map((p) => p.id)).toEqual([c.id]);
    expect(archivedItems[0]?.archivedAt).toBe(now.toISOString());
  });

  it("reports the caller's Role", async () => {
    const s = setup();
    const p = await created(s);
    s.repo.memberships.push({ projectId: p.id, userId: member, role: "REVIEWER" });
    expect((await listProjects(s.repo, member))[0]?.role).toBe("Reviewer");
  });

  it("rejects an unknown filter value with 400", async () => {
    const s = setup();
    const res = await s.collection.GET(request("/api/projects?archived=yes", "GET"));
    expect(res.status).toBe(400);
    expect((await errorOf(res)).fields).toEqual(["archived"]);
  });
});

describe("PATCH /api/projects/:projectId", () => {
  const patch = (s: Setup, id: string, body: unknown) =>
    s.settings(request(`/api/projects/${id}`, "PATCH", body), ctx(id));

  it("saves name, Base_URL and normalized, deduplicated origins", async () => {
    const s = setup();
    const p = await created(s);
    const res = await patch(s, p.id, {
      name: " Renamed ",
      baseUrl: "https://new.site.test/",
      allowedOrigins: [
        "HTTPS://New.Site.Test:443",
        "https://new.site.test/",
        "http://localhost:8080",
      ],
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      name: "Renamed",
      baseUrl: "https://new.site.test/",
      allowedOrigins: ["https://new.site.test", "http://localhost:8080"],
    });
    expect(s.repo.projects[0]).toMatchObject({
      name: "Renamed",
      allowedOrigins: ["https://new.site.test", "http://localhost:8080"],
    });
  });

  it.each([
    ["a path", ["https://site.test/path"]],
    ["a query", ["https://site.test?x=1"]],
    ["a fragment", ["https://site.test#x"]],
    ["a wildcard", ["https://*.site.test"]],
    ["another scheme", ["ftp://site.test"]],
    ["zero entries", []],
    ["21 entries", Array.from({ length: 21 }, (_, i) => `https://s${i}.site.test`)],
  ])("rejects origins with %s and saves nothing", async (_n, allowedOrigins) => {
    const s = setup();
    const p = await created(s);
    const res = await patch(s, p.id, {
      name: "Changed",
      baseUrl: "https://site.test",
      allowedOrigins,
    });
    expect(res.status).toBe(400);
    expect((await errorOf(res)).fields).toEqual(["allowedOrigins"]);
    expect(s.repo.projects[0]).toMatchObject({
      name: "Site",
      allowedOrigins: ["https://site.test"],
    });
  });

  it("accepts 20 entries", async () => {
    const s = setup();
    const p = await created(s);
    const allowedOrigins = Array.from({ length: 20 }, (_, i) => `https://s${i}.site.test`);
    const res = await patch(s, p.id, {
      name: "Site",
      baseUrl: "https://site.test",
      allowedOrigins,
    });
    expect(res.status).toBe(200);
  });

  it("returns 403 for a Member and 404 for a non-member, saving nothing", async () => {
    const s = setup();
    const p = await created(s);
    s.repo.memberships.push({ projectId: p.id, userId: member, role: "MEMBER" });
    const body = {
      name: "Hijack",
      baseUrl: "https://site.test",
      allowedOrigins: ["https://evil.test"],
    };
    s.signIn(member);
    expect((await patch(s, p.id, body)).status).toBe(403);
    s.signIn(outsider);
    expect((await patch(s, p.id, body)).status).toBe(404);
    expect(s.repo.projects[0]?.name).toBe("Site");
  });
});

describe("POST /api/projects/:projectId/archive", () => {
  const archive = (s: Setup, id: string) =>
    s.archive(request(`/api/projects/${id}/archive`, "POST"), ctx(id));

  it("sets archivedAt to the server time and keeps Memberships", async () => {
    const s = setup();
    const p = await created(s);
    const res = await archive(s, p.id);
    expect(res.status).toBe(200);
    expect(((await res.json()) as ProjectDTO).archivedAt).toBe(now.toISOString());
    expect(s.repo.projects[0]?.archivedAt).toEqual(now);
    expect(s.repo.memberships).toHaveLength(1);
  });

  it("keeps the first timestamp when archived again", async () => {
    const s = setup();
    const p = await created(s);
    const first = new Date("2025-06-01T00:00:00Z");
    await s.repo.archive(p.id, first);
    const res = await archive(s, p.id);
    expect(res.status).toBe(200);
    expect(s.repo.projects[0]?.archivedAt).toEqual(first);
  });

  it("returns 403 for a Member", async () => {
    const s = setup();
    const p = await created(s);
    s.repo.memberships.push({ projectId: p.id, userId: member, role: "MEMBER" });
    s.signIn(member);
    expect((await archive(s, p.id)).status).toBe(403);
    expect(s.repo.projects[0]?.archivedAt).toBeNull();
  });
});

describe("createProject", () => {
  it("passes the transaction error to onFailure", async () => {
    const s = setup();
    const boom = new Error("boom");
    s.repo.membershipFailure = boom;
    const seen: unknown[] = [];
    await expect(
      createProject(s.repo, owner, { name: "Site", baseUrl: "https://site.test" }, (e) =>
        seen.push(e),
      ),
    ).rejects.toMatchObject({ code: "project_not_created", status: 500 });
    expect(seen).toEqual([boom]);
  });
});
