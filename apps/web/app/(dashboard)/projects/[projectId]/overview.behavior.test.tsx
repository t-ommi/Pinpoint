// @vitest-environment jsdom
// Project overview Role-based controls (Req 6.14): the Settings link renders only when
// can(role, "project.settings"). The Urgent_Section (Req 8.2–8.5): listed fields, total, the
// "view all" link above 10 and the empty state. The server context and loaders are replaced per test.
import { ROLES, STATUSES, can } from "@pinpoint/shared";
import type { Role } from "@pinpoint/shared";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { UrgentSection } from "@/server/services/dashboard";

import ProjectOverviewPage from "./page";

const PROJECT_ID = "0b7e6f1e-3c1a-4d8b-9a55-6b8f2f3f9e10";
const FEEDBACK_ID = "7d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const ctx = vi.hoisted(() => ({
  role: "Owner" as Role,
  urgent: { total: 0, items: [] } as UrgentSection,
  urgentCalls: [] as unknown[][],
}));

vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("@/server/services/dashboard", async () => {
  const { STATUSES: statuses } = await import("@pinpoint/shared");
  return {
    URGENT_LIMIT: 10,
    prismaDashboardRepo: {},
    loadStatusCounts: async () => ({
      total: statuses.length,
      byStatus: Object.fromEntries(statuses.map((s) => [s, 1])),
    }),
    loadUrgent: async (...args: unknown[]) => {
      ctx.urgentCalls.push(args);
      return ctx.urgent;
    },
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

afterEach(() => {
  cleanup();
  ctx.urgent = { total: 0, items: [] };
  ctx.urgentCalls = [];
});

const renderPage = async () =>
  render(await ProjectOverviewPage({ params: Promise.resolve({ projectId: PROJECT_ID }) }));

const urgentSection = () => screen.getByRole("region", { name: /Urgent unresolved feedback/ });

const item = (n: number) => ({
  id: n === 0 ? FEEDBACK_ID : `id-${n}`,
  title: `Checkout button broken ${n}`,
  status: "In progress" as const,
  category: "Bug" as const,
  pageUrl: "https://site.test/checkout",
  authorName: "Grace",
  createdAt: new Date("2026-03-04T05:06:07.000Z"),
});

describe("ProjectOverviewPage", () => {
  it.each(ROLES)("shows the Settings link only when can() permits it for %s", async (role) => {
    ctx.role = role;
    await renderPage();
    const settings = screen.queryByRole("link", { name: "Settings" });
    expect(settings !== null).toBe(can(role, "project.settings"));
    if (settings !== null) {
      expect(settings.getAttribute("href")).toBe(`/projects/${PROJECT_ID}/settings`);
    }
    expect(screen.getByRole("link", { name: "View feedback" })).toBeTruthy();
    expect(screen.getByText(`Your role: ${role}`)).toBeTruthy();
    expect(screen.getAllByText(String(STATUSES.length))).toHaveLength(1); // the total
  });

  it("shows the empty state when there is no urgent unresolved feedback", async () => {
    await renderPage();
    const section = within(urgentSection());
    expect(section.getByText("There is no urgent unresolved feedback.")).toBeTruthy();
    expect(section.getByText("Total: 0")).toBeTruthy();
    expect(section.queryByRole("listitem")).toBeNull();
    expect(section.queryByRole("link", { name: /View all/ })).toBeNull();
    expect(ctx.urgentCalls).toEqual([[{}, PROJECT_ID]]);
  });

  it("lists each urgent item with its fields and thread link, without view all at 10", async () => {
    ctx.urgent = { total: 1, items: [item(0)] };
    await renderPage();
    const section = within(urgentSection());
    const [row] = section.getAllByRole("listitem");
    const li = within(row!);
    expect(li.getByRole("link", { name: "Checkout button broken 0" }).getAttribute("href")).toBe(
      `/projects/${PROJECT_ID}/feedback/${FEEDBACK_ID}`,
    );
    expect(li.getByText("In progress")).toBeTruthy();
    expect(li.getByText("Bug")).toBeTruthy();
    expect(li.getByText("https://site.test/checkout")).toBeTruthy();
    expect(li.getByText("Grace")).toBeTruthy();
    expect(row!.querySelector("time")?.getAttribute("dateTime")).toBe("2026-03-04T05:06:07.000Z");
    expect(section.getByText("Total: 1")).toBeTruthy();
    expect(section.queryByText("There is no urgent unresolved feedback.")).toBeNull();

    cleanup();
    ctx.urgent = { total: 10, items: Array.from({ length: 10 }, (_, i) => item(i)) };
    await renderPage();
    expect(within(urgentSection()).queryByRole("link", { name: /View all/ })).toBeNull();
  });

  it("links to the Urgent-filtered feedback list when the total exceeds 10", async () => {
    ctx.urgent = { total: 11, items: Array.from({ length: 10 }, (_, i) => item(i)) };
    await renderPage();
    const section = within(urgentSection());
    expect(section.getAllByRole("listitem")).toHaveLength(10);
    expect(section.getByText("Total: 11")).toBeTruthy();
    expect(section.getByRole("link", { name: /View all/ }).getAttribute("href")).toBe(
      `/projects/${PROJECT_ID}/feedback?priority=Urgent`,
    );
  });
});
