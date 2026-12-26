// @vitest-environment jsdom
// Project settings behavior (Req 5.9, 6.14, 22.2, 22.9, 29.1 to 29.3, 29.10). Complements
// settings.test.tsx. The server context and env are replaced so the page renders per Role;
// `fetch` is a stub server per test.
import { ROLES, can } from "@pinpoint/shared";
import type { Role } from "@pinpoint/shared";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LiveRegionProvider, REQUEST_ERROR_MESSAGES } from "@/components/ui-state";

import { InvitesSection } from "./invites-section";
import ProjectSettingsPage from "./page";
import { widgetSnippet } from "./settings-logic";
import { WidgetSnippet } from "./widget-snippet";

const PROJECT_ID = "0b7e6f1e-3c1a-4d8b-9a55-6b8f2f3f9e10";
const APP_URL = "https://app.example.test";

const ctx = vi.hoisted(() => ({ role: "Owner" as Role }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn(), push: vi.fn() }),
}));
vi.mock("@/server/env", () => ({ getEnv: () => ({ APP_URL: "https://app.example.test" }) }));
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

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const liveRegion = () =>
  screen.getAllByRole("status").find((el) => el.getAttribute("aria-live") === "polite");

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn(async () => json(200, { items: [] }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ProjectSettingsPage Role-based controls", () => {
  it.each(ROLES)("renders each section only when can() permits it for %s", async (role) => {
    ctx.role = role;
    const page = await ProjectSettingsPage({ params: Promise.resolve({ projectId: PROJECT_ID }) });
    render(<LiveRegionProvider>{page}</LiveRegionProvider>);
    await waitFor(() => expect(screen.queryAllByRole("status", { busy: true })).toHaveLength(0));

    const heading = (name: string) => screen.queryByRole("heading", { name }) !== null;
    expect(screen.queryByRole("button", { name: "Save settings" }) !== null).toBe(
      can(role, "project.settings"),
    );
    expect(heading("Widget snippet")).toBe(can(role, "project.settings"));
    expect(heading("Members")).toBe(can(role, "membership.list"));
    expect(heading("Invites")).toBe(can(role, "invite.create") || can(role, "invite.list"));
    expect(screen.queryByLabelText("Email") !== null).toBe(can(role, "invite.create"));
    expect(heading("Archive project")).toBe(can(role, "project.archive"));
    if (can(role, "project.settings")) {
      expect(screen.getByTestId("widget-snippet").textContent).toBe(
        widgetSnippet(APP_URL, PROJECT_ID),
      );
    } else {
      expect(fetchMock).not.toHaveBeenCalled();
      expect(screen.getByText(/Only Owners of this project/)).toBeTruthy();
    }
  });
});

describe("WidgetSnippet", () => {
  it("shows the snippet as literal text and copies it", async () => {
    const snippet = widgetSnippet(APP_URL, PROJECT_ID);
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const { container } = render(
      <LiveRegionProvider>
        <WidgetSnippet snippet={snippet} />
      </LiveRegionProvider>,
    );
    expect(screen.getByTestId("widget-snippet").textContent).toBe(snippet);
    expect(container.querySelector("script")).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy snippet" })));
    expect(writeText).toHaveBeenCalledWith(snippet);
    expect(liveRegion()?.textContent).toBe("Snippet copied.");
  });
});

describe("InvitesSection", () => {
  const renderInvites = (role: Role = "Owner") =>
    render(
      <LiveRegionProvider>
        <InvitesSection projectId={PROJECT_ID} role={role} />
      </LiveRegionProvider>,
    );

  it("moves from loading to an error with retry, then to the empty state", async () => {
    fetchMock.mockResolvedValueOnce(json(500, { error: { code: "internal", message: "x" } }));
    renderInvites();
    expect(screen.getByRole("status", { name: "Loading invites…" })).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(REQUEST_ERROR_MESSAGES.server),
    );
    expect(screen.queryByRole("status", { name: "Loading invites…" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getByText("No pending invites yet")).toBeTruthy());
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.map((call) => String(call[0]))).toEqual([
      `/api/projects/${PROJECT_ID}/invites`,
      `/api/projects/${PROJECT_ID}/invites`,
    ]);
  });

  it("shows the created Invite_Link once with a copy button and lists the Invite without it", async () => {
    const inviteLink = `${APP_URL}/invite/secret-token-value`;
    const created = {
      id: "9b1f0c4e-6a2d-4c3b-8e5f-1a2b3c4d5e6f",
      email: "bea@example.test",
      role: "Reviewer",
      expiresAt: "2026-01-08T00:00:00.000Z",
      inviteLink,
    };
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) =>
      init?.method === "POST" ? json(201, created) : json(200, { items: [] }),
    );
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    renderInvites();
    await waitFor(() => expect(screen.getByText("No pending invites yet")).toBeTruthy());

    fireEvent.change(screen.getByLabelText("Email"), { target: { value: created.email } });
    fireEvent.change(screen.getByLabelText("Role"), { target: { value: "Reviewer" } });
    fireEvent.click(screen.getByRole("button", { name: "Create invite" }));
    const linkInput = (await screen.findByLabelText("Invite link")) as HTMLInputElement;
    expect(linkInput.value).toBe(inviteLink);
    expect(JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body))).toEqual({
      email: created.email,
      role: "Reviewer",
    });

    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Copy invite link" })),
    );
    expect(writeText).toHaveBeenCalledWith(inviteLink);
    expect(screen.getAllByText("Invite link copied.")).toHaveLength(2); // visible and announced

    const pending = screen.getByRole("list", { name: "Pending invites" });
    expect(pending.textContent).toContain(created.email);
    expect(pending.textContent).not.toContain("secret-token-value");
  });
});
