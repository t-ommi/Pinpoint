import { describe, expect, it } from "vitest";
import { buildProjectList, filterProjects } from "./project-list";
import type { ProjectListMembership, ProjectListProject } from "./project-list";

const USER = "u1";

function project(id: string, name: string, archivedAt: Date | null = null): ProjectListProject {
  return { id, name, baseUrl: `https://${id}.example.test`, archivedAt, openCount: 1 };
}

const projects = [
  project("p1", "beta"),
  project("p2", "Alpha"),
  project("p3", "gamma", new Date("2026-01-01T00:00:00Z")),
  project("p4", "delta"),
];
const memberships: ProjectListMembership[] = [
  { projectId: "p1", userId: USER, role: "Owner" },
  { projectId: "p2", userId: USER, role: "Reviewer" },
  { projectId: "p3", userId: USER, role: "Member" },
  { projectId: "p4", userId: "someone-else", role: "Owner" },
];

describe("buildProjectList", () => {
  it("lists the User's active Projects with their Role, sorted case-insensitively", () => {
    expect(buildProjectList(USER, projects, memberships)).toEqual([
      {
        id: "p2",
        name: "Alpha",
        baseUrl: "https://p2.example.test",
        role: "Reviewer",
        openCount: 1,
      },
      { id: "p1", name: "beta", baseUrl: "https://p1.example.test", role: "Owner", openCount: 1 },
    ]);
  });

  it("lists only archived Projects with the archived filter", () => {
    expect(
      buildProjectList(USER, projects, memberships, { archived: true }).map((p) => p.id),
    ).toEqual(["p3"]);
  });
});

describe("filterProjects", () => {
  const list = buildProjectList(USER, projects, memberships);

  it("returns the full list for an empty or whitespace query", () => {
    expect(filterProjects(list, "")).toEqual(list);
    expect(filterProjects(list, "   ")).toEqual(list);
  });

  it("matches name or Base_URL case-insensitively after trimming", () => {
    expect(filterProjects(list, "  ALP ").map((p) => p.id)).toEqual(["p2"]);
    expect(filterProjects(list, "P1.EXAMPLE").map((p) => p.id)).toEqual(["p1"]);
    expect(filterProjects(list, "nothing")).toEqual([]);
  });
});
