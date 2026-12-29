// @vitest-environment jsdom
// Dashboard indicators for Area, Group and edited Markup in the feedback list and the thread view
// (annotation-tools Req 9.1, 9.4, 16.16, 17.11). The badge component itself is covered in
// annotation-badges.test.tsx; these tests check what the list and the thread render, and that the
// Category and Status filters behave the same with Area_Feedback in the list.
import type { Anchor, AreaV1, FeedbackDTO } from "@pinpoint/shared";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveRegionProvider } from "@/components/ui-state";
import { FeedbackBrowser } from "./feedback-browser";
import { ThreadView } from "./thread-view";

const PID = "11111111-1111-4111-8111-111111111111";
const PATHNAME = `/projects/${PID}/feedback`;
const EDITED_AT = "2026-12-27T10:00:00.000Z";

const router = { replace: vi.fn(), push: vi.fn(), refresh: vi.fn() };
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => PATHNAME,
}));

const anchor: Anchor = {
  version: 1,
  tagName: "section",
  selector: "main > section:nth-of-type(1)",
  stableAttributes: {},
  ariaLabel: null,
  textExcerpt: null,
  relativeX: 0.5,
  relativeY: 0.5,
  viewportWidth: 1280,
  viewportHeight: 720,
};
const area: AreaV1 = {
  version: 1,
  box: [0.1, 0.2, 0.5, 0.3],
  shape: [],
  arrows: [[0.1, 0.2, 0.4, 0.4]],
};

const base = (id: string, title: string): FeedbackDTO => ({
  id,
  projectId: PID,
  pageId: "33333333-3333-4333-8333-333333333333",
  canonicalUrl: "https://site.test/",
  authorId: "44444444-4444-4444-8444-444444444444",
  authorName: "Ada",
  title,
  body: "Body",
  category: "Bug",
  status: "Open",
  anchor,
  createdAt: "2026-01-01T00:00:00.000Z",
  resolvedAt: null,
  priority: "None",
  environment: null,
  pinNumber: 1,
  contentVersion: 1,
  editedAt: null,
});
const element = base("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "Element item");
const areaItem: FeedbackDTO = {
  ...base("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "Area item"),
  area,
  group: null,
  markupVersion: 1,
  markupEditedAt: null,
};
const groupItem: FeedbackDTO = {
  ...base("cccccccc-cccc-4ccc-8ccc-cccccccccccc", "Group item"),
  area: null,
  group: {
    version: 1,
    items: [
      { anchor, area: null },
      { anchor, area },
    ],
  },
  markupVersion: 3,
  markupEditedAt: EDITED_AT,
};

const renderBrowser = (props: Partial<Parameters<typeof FeedbackBrowser>[0]> = {}) =>
  render(
    <FeedbackBrowser
      projectId={PID}
      role="Member"
      filters={{}}
      initial={{ items: [element, areaItem, groupItem] }}
      authors={[]}
      pages={[]}
      {...props}
    />,
  );

/** The list entry that holds the link with `title`. */
const entry = (title: string) =>
  screen.getByRole("link", { name: title }).closest("li") as HTMLElement;

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn());
  router.replace.mockClear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("FeedbackBrowser annotation indicators (Req 9.1, 16.16, 17.11)", () => {
  it("labels Area, Group and edited Markup with text on the matching entries only", () => {
    renderBrowser();
    const plain = within(entry("Element item"));
    expect(plain.queryByText("Area")).toBeNull();
    expect(plain.queryByText(/^Group ·/)).toBeNull();
    expect(plain.queryByText(/Markup edited/)).toBeNull();

    const painted = within(entry("Area item"));
    expect(painted.getByText("Area")).toBeTruthy();
    expect(painted.queryByText(/^Group ·/)).toBeNull();
    expect(painted.queryByText(/Markup edited/)).toBeNull();

    const grouped = within(entry("Group item"));
    expect(grouped.queryByText("Area")).toBeNull();
    // The Primary_Item plus the two stored Group_Items.
    expect(grouped.getByText("Group · 3 items")).toBeTruthy();
    const edited = grouped.getByText(/Markup edited/);
    expect(edited.querySelector("time")?.getAttribute("dateTime")).toBe(EDITED_AT);
  });
});

describe("FeedbackBrowser filters with Area_Feedback (Req 9.4)", () => {
  it("lists Area and Group Feedback under the active Category and Status filters", () => {
    renderBrowser({ filters: { category: "Bug", status: "Open" } });
    expect(screen.queryByText("No Feedback matches the active filters.")).toBeNull();
    expect(screen.getByRole("link", { name: "Area item" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Group item" })).toBeTruthy();
    expect((screen.getByLabelText("Category") as HTMLSelectElement).value).toBe("Bug");
    expect((screen.getByLabelText("Status") as HTMLSelectElement).value).toBe("Open");
  });

  it("writes the same Category and Status query strings as for element Feedback", () => {
    renderBrowser();
    fireEvent.change(screen.getByLabelText("Category"), { target: { value: "Design" } });
    expect(router.replace).toHaveBeenLastCalledWith(`${PATHNAME}?category=Design`, {
      scroll: false,
    });
    cleanup();
    renderBrowser({ filters: { category: "Design" } });
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "Resolved" } });
    // No Markup-related key is added to the query.
    expect(router.replace).toHaveBeenLastCalledWith(`${PATHNAME}?status=Resolved&category=Design`, {
      scroll: false,
    });
  });
});

describe("ThreadView annotation indicators (Req 9.1, 16.16, 17.11)", () => {
  const renderThread = (feedback: FeedbackDTO) =>
    render(
      <LiveRegionProvider>
        <ThreadView projectId={PID} role="Member" initialFeedback={feedback} initialReplies={[]} />
      </LiveRegionProvider>,
    );

  it("shows the Group count and the Markup edited time in the thread", () => {
    renderThread(groupItem);
    expect(screen.getByText("Group · 3 items")).toBeTruthy();
    expect(
      screen
        .getByText(/Markup edited/)
        .querySelector("time")
        ?.getAttribute("dateTime"),
    ).toBe(EDITED_AT);
    expect(screen.queryByText("Area")).toBeNull();
  });

  it("shows Area on Area_Feedback and no indicator on element Feedback", () => {
    renderThread(areaItem);
    expect(screen.getByText("Area")).toBeTruthy();
    cleanup();
    renderThread(element);
    expect(screen.queryByText("Area")).toBeNull();
    expect(screen.queryByText(/^Group ·/)).toBeNull();
    expect(screen.queryByText(/Markup edited/)).toBeNull();
  });
});
