// @vitest-environment jsdom
// Project list empty and filtered-empty states (Req 5.8, 24.2, 29.2, 29.8).
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { ProjectListItem } from "@/lib/project-list";

import { ProjectList } from "./project-list";

afterEach(cleanup);

const items: ProjectListItem[] = [
  { id: "p1", name: "Marketing site", baseUrl: "https://a.test", role: "Owner", openCount: 2 },
  { id: "p2", name: "Docs", baseUrl: "https://b.test", role: "Reviewer", openCount: 0 },
];

describe("ProjectList", () => {
  it("shows the empty state with a New project action when there are no Projects", () => {
    render(<ProjectList items={[]} archived={false} />);
    expect(screen.getByText("No projects yet")).toBeTruthy();
    expect(screen.getByRole("link", { name: "New project" }).getAttribute("href")).toBe(
      "/projects/new",
    );
  });

  it("shows an archived empty state with no action", () => {
    render(<ProjectList items={[]} archived />);
    expect(screen.getByText("No archived projects yet")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "New project" })).toBeNull();
    expect(screen.getByRole("link", { name: "Archived" }).getAttribute("aria-current")).toBe(
      "page",
    );
  });

  it("shows the filtered-empty state for an unmatched search and clears it", () => {
    render(<ProjectList items={items} archived={false} />);
    const search = screen.getByLabelText("Search projects") as HTMLInputElement;
    fireEvent.change(search, { target: { value: "zzz" } });
    expect(screen.getByText("No project matches the active filters.")).toBeTruthy();
    expect(screen.queryByText("No projects yet")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(search.value).toBe("");
    expect(screen.getByRole("link", { name: "Marketing site" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Docs" })).toBeTruthy();
  });
});
