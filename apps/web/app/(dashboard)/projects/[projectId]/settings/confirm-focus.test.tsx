// @vitest-environment jsdom
// Inline confirmations in Project settings move focus to the confirmation and return it to the
// control that opened them on Cancel (Req 29.9). Every button has an accessible name (Req 29.5).
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LiveRegionProvider } from "@/components/ui-state";

import { ArchiveSection } from "./archive-section";
import { MembersSection } from "./members-section";

const PROJECT_ID = "0b7e6f1e-3c1a-4d8b-9a55-6b8f2f3f9e10";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn(), push: vi.fn() }),
}));

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const MEMBERS = [
  { id: "m1", userId: "u1", name: "Ada", email: "ada@example.test", role: "Owner" },
  { id: "m2", userId: "u2", name: "Bo", email: "bo@example.test", role: "Member" },
];

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => json(200, { items: MEMBERS })),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Every button on screen has a non-empty accessible name. */
function expectNamedButtons() {
  const all = screen.getAllByRole("button");
  expect(all.length).toBeGreaterThan(0);
  expect(screen.getAllByRole("button", { name: /\S/ })).toHaveLength(all.length);
}

describe("ArchiveSection confirmation focus", () => {
  it("focuses Confirm on open and returns focus to Archive on Cancel", () => {
    render(
      <LiveRegionProvider>
        <ArchiveSection projectId={PROJECT_ID} initialArchivedAt={null} />
      </LiveRegionProvider>,
    );
    expect(document.activeElement).toBe(document.body);
    fireEvent.click(screen.getByRole("button", { name: "Archive project" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Confirm archive" }));
    expectNamedButtons();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Archive project" }));
  });
});

describe("MembersSection removal focus", () => {
  it("focuses Confirm removal on open and returns focus to that row's Remove on Cancel", async () => {
    render(
      <LiveRegionProvider>
        <MembersSection projectId={PROJECT_ID} role="Owner" currentUserId="u1" />
      </LiveRegionProvider>,
    );
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Remove" })).toHaveLength(2));
    expectNamedButtons();
    const second = screen.getAllByRole("button", { name: "Remove" })[1]!;
    act(() => second.focus());
    fireEvent.click(second);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Confirm removal" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    const removes = screen.getAllByRole("button", { name: "Remove" });
    expect(removes).toHaveLength(2);
    expect(document.activeElement).toBe(removes[1]);
  });
});
