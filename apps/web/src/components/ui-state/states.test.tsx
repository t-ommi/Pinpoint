// @vitest-environment jsdom
// Shared UI states (Req 29.1, 29.2, 29.3, 29.8, 29.10, 30.6). Fuller Dashboard component tests
// live with the pages.
import { CATEGORIES, PRIORITIES, STATUSES } from "@pinpoint/shared";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CategoryBadge, PriorityBadge, StatusBadge } from "./badges";
import { LiveRegionProvider, useAnnounce } from "./live-region";
import { EmptyState, ErrorState, FilteredEmptyState, LoadingState } from "./states";

afterEach(cleanup);

describe("LoadingState", () => {
  it("has an accessible name saying the content is loading", () => {
    render(<LoadingState label="projects" />);
    expect(screen.getByRole("status", { name: "Loading projects…" })).toBeTruthy();
  });
});

describe("EmptyState", () => {
  const actions = [
    { label: "Invite people", op: "invite.create" as const, onClick: vi.fn() },
    { label: "Open the review workspace", op: "feedback.create" as const, href: "/review" },
  ];

  it("names the item type and shows the first action the Role permits", () => {
    render(<EmptyState itemType="Feedback" role="Owner" actions={actions} />);
    expect(screen.getByText("No Feedback yet")).toBeTruthy();
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Invite people"]);
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("falls back to a lower action for a lower Role", () => {
    render(<EmptyState itemType="Feedback" role="Reviewer" actions={actions} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("link", { name: "Open the review workspace" })).toBeTruthy();
  });

  it("shows no control when the Role permits no action", () => {
    render(
      <EmptyState
        itemType="Invites"
        role="Member"
        actions={[{ label: "Invite people", op: "invite.create", onClick: () => {} }]}
      />,
    );
    expect(screen.getByText("No Invites yet")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("FilteredEmptyState", () => {
  it("states no Feedback matches and clears filters", () => {
    const onClear = vi.fn();
    render(<FilteredEmptyState onClearFilters={onClear} />);
    expect(screen.getByText("No Feedback matches the active filters.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(onClear).toHaveBeenCalledTimes(1);
  });
});

describe("ErrorState", () => {
  it("shows the message as an alert, as text, with a retry control", () => {
    const onRetry = vi.fn();
    render(<ErrorState message="<b>Server</b> failed" onRetry={onRetry} />);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe("<b>Server</b> failed");
    expect(alert.querySelector("b")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe("LiveRegionProvider", () => {
  function Announcer({ message }: { message: string }) {
    const announce = useAnnounce();
    return (
      <button type="button" onClick={() => announce(message)}>
        Save
      </button>
    );
  }

  it("announces politely without moving focus", () => {
    render(
      <LiveRegionProvider>
        <Announcer message="Reply posted." />
      </LiveRegionProvider>,
    );
    const button = screen.getByRole("button", { name: "Save" });
    button.focus();
    act(() => button.click());
    const region = screen.getByRole("status");
    expect(region.getAttribute("aria-live")).toBe("polite");
    expect(region.textContent).toBe("Reply posted.");
    expect(document.activeElement).toBe(button);
  });

  it("replaces the text node when the same message repeats", () => {
    render(
      <LiveRegionProvider>
        <Announcer message="Status changed." />
      </LiveRegionProvider>,
    );
    const button = screen.getByRole("button");
    act(() => button.click());
    const first = screen.getByRole("status").firstElementChild;
    act(() => button.click());
    const second = screen.getByRole("status").firstElementChild;
    expect(second?.textContent).toBe("Status changed.");
    expect(second).not.toBe(first);
  });

  it("throws outside a provider", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<Announcer message="x" />)).toThrow(/LiveRegionProvider/);
    vi.restoreAllMocks();
  });
});

describe("StatusBadge and CategoryBadge", () => {
  it("show each value name with a distinct color class", () => {
    render(
      <div>
        {STATUSES.map((s) => (
          <StatusBadge key={s} status={s} />
        ))}
        {CATEGORIES.map((c) => (
          <CategoryBadge key={c} category={c} />
        ))}
      </div>,
    );
    const statusBadges = STATUSES.map((s) => screen.getByText(s));
    const categoryBadges = CATEGORIES.map((c) => screen.getByText(c));
    const bgClass = (el: HTMLElement) =>
      el.className.split(" ").find((c) => /^bg-(status|category)-/.test(c));
    expect(new Set(statusBadges.map(bgClass)).size).toBe(STATUSES.length);
    expect(new Set(categoryBadges.map(bgClass)).size).toBe(CATEGORIES.length);
    expect(statusBadges.every((b) => bgClass(b) !== undefined)).toBe(true);
    expect(categoryBadges.every((b) => bgClass(b) !== undefined)).toBe(true);
  });
});

describe("PriorityBadge (Req 6.7)", () => {
  it("shows each Priority name with a distinct color class", () => {
    render(
      <div>
        {PRIORITIES.map((p) => (
          <PriorityBadge key={p} priority={p} />
        ))}
      </div>,
    );
    const badges = PRIORITIES.map((p) => screen.getByText(p).closest<HTMLElement>("[data-slot]")!);
    const bgClass = (el: HTMLElement) =>
      el.className.split(" ").find((c) => /^bg-priority-/.test(c));
    expect(badges.every((b) => bgClass(b) !== undefined)).toBe(true);
    expect(new Set(badges.map(bgClass)).size).toBe(PRIORITIES.length);
  });

  it("marks only Urgent with a hidden glyph and visually hidden text", () => {
    render(
      <div>
        {PRIORITIES.map((p) => (
          <PriorityBadge key={p} priority={p} />
        ))}
      </div>,
    );
    const glyphs = screen.getAllByTestId("priority-urgent-glyph");
    expect(glyphs).toHaveLength(1);
    const glyph = glyphs[0]!;
    expect(glyph.textContent).toBe("!");
    expect(glyph.getAttribute("aria-hidden")).toBe("true");
    const urgentBadge = glyph.closest<HTMLElement>("[data-slot]")!;
    expect(urgentBadge.dataset.priority).toBe("urgent");
    const hidden = screen.getByText("urgent", { exact: true });
    expect(hidden.className).toContain("sr-only");
    expect(urgentBadge.contains(hidden)).toBe(true);
  });
});
