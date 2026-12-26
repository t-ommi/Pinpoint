// @vitest-environment jsdom
// Project overview Role-based controls (Req 6.14): the Settings link renders only when
// can(role, "project.settings"). The server context and counts are replaced per test.
import { ROLES, STATUSES, can } from "@pinpoint/shared";
import type { Role } from "@pinpoint/shared";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import ProjectOverviewPage from "./page";

const PROJECT_ID = "0b7e6f1e-3c1a-4d8b-9a55-6b8f2f3f9e10";
const ctx = vi.hoisted(() => ({ role: "Owner" as Role }));

vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("@/server/services/dashboard", async () => {
  const { STATUSES: statuses } = await import("@pinpoint/shared");
  return {
    prismaDashboardRepo: {},
    loadStatusCounts: async () => ({
      total: statuses.length,
      byStatus: Object.fromEntries(statuses.map((s) => [s, 1])),
    }),
  };
});
vi.mock("@/server/project-context", () => ({
  getProjectContext: async (projectId: string) => ({
    user: { id: "u1", name: "Ada", email: "ada@example.test" },
    project: {
      id: projectId,
      name: "Site",
      baseUrl: "https://site.test",
      allowedOrigins: ["https://site.test"],
      archivedAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      role: ctx.role,
    },
    role: ctx.role,
  }),
}));

afterEach(cleanup);

describe("ProjectOverviewPage", () => {
  it.each(ROLES)("shows the Settings link only when can() permits it for %s", async (role) => {
    ctx.role = role;
    render(await ProjectOverviewPage({ params: Promise.resolve({ projectId: PROJECT_ID }) }));
    const settings = screen.queryByRole("link", { name: "Settings" });
    expect(settings !== null).toBe(can(role, "project.settings"));
    if (settings !== null) {
      expect(settings.getAttribute("href")).toBe(`/projects/${PROJECT_ID}/settings`);
    }
    expect(screen.getByRole("link", { name: "View feedback" })).toBeTruthy();
    expect(screen.getByText(`Your role: ${role}`)).toBeTruthy();
    expect(screen.getAllByText(String(STATUSES.length))).toHaveLength(1); // the total
  });
});
