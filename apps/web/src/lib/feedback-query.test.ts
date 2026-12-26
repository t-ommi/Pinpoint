// Pure feedback page helpers (Req 21.3, 21.7, 24.4, 24.5). Properties 39 and 44 are covered by
// separate property tests.
import { STATUSES } from "@pinpoint/shared";
import { describe, expect, it } from "vitest";
import {
  filtersToQuery,
  formatTimestamp,
  groupByPage,
  hasActiveFilters,
  queryToFilters,
  reviewWorkspaceHref,
} from "./feedback-query";

const AUTHOR = "6f1c2b0e-8a8f-4c7e-9a43-1d2e3f4a5b6c";
const PAGE = "0b9d1c2e-3f4a-4b5c-8d6e-7f8091a2b3c4";

describe("filtersToQuery / queryToFilters", () => {
  it("writes set filters under the API parameter names and omits cleared ones", () => {
    const inProgress = STATUSES[1];
    expect(filtersToQuery({ status: inProgress, pageId: PAGE })).toBe(
      `status=${inProgress.replaceAll(" ", "+")}&pageId=${PAGE}`,
    );
    expect(filtersToQuery({})).toBe("");
  });

  it("reads filters from a query string, URLSearchParams and Next searchParams", () => {
    const expected = { category: "Bug", authorId: AUTHOR };
    expect(queryToFilters(`?category=Bug&authorId=${AUTHOR}`)).toEqual(expected);
    expect(queryToFilters(new URLSearchParams({ category: "Bug", authorId: AUTHOR }))).toEqual(
      expected,
    );
    expect(queryToFilters({ category: "Bug", authorId: AUTHOR, other: "x" })).toEqual(expected);
  });

  it("treats invalid and repeated values as cleared", () => {
    expect(queryToFilters("status=Done&category=Bug&category=Design&authorId=nope")).toEqual({});
    expect(queryToFilters({ status: ["Open", "Resolved"] })).toEqual({});
  });

  it("reports whether any filter is active", () => {
    expect(hasActiveFilters({})).toBe(false);
    expect(hasActiveFilters({ status: "Open" })).toBe(true);
  });
});

describe("groupByPage", () => {
  const item = (id: string, canonicalUrl: string, createdAt: string) => ({
    id,
    pageId: `page-${canonicalUrl}`,
    canonicalUrl,
    createdAt,
  });

  it("sorts groups by Canonical_URL and items newest first", () => {
    const groups = groupByPage([
      item("a", "https://b.test/", "2026-01-01T00:00:00.000Z"),
      item("b", "https://a.test/", "2026-01-01T00:00:00.000Z"),
      item("c", "https://b.test/", "2026-01-02T00:00:00.000Z"),
    ]);
    expect(groups.map((g) => g.canonicalUrl)).toEqual(["https://a.test/", "https://b.test/"]);
    expect(groups[1]?.items.map((i) => i.id)).toEqual(["c", "a"]);
  });

  it("returns no groups for no Feedback", () => {
    expect(groupByPage([])).toEqual([]);
  });
});

describe("reviewWorkspaceHref", () => {
  it("carries the Page Canonical_URL and the thread", () => {
    const href = reviewWorkspaceHref("p1", "https://site.test/a?b=1&c=2", "f1");
    const url = new URL(href, "https://app.test");
    expect(url.pathname).toBe("/projects/p1/review");
    expect(url.searchParams.get("page")).toBe("https://site.test/a?b=1&c=2");
    expect(url.searchParams.get("thread")).toBe("f1");
  });
});

describe("formatTimestamp", () => {
  it("formats in UTC", () => {
    expect(formatTimestamp("2026-03-04T05:06:00.000Z")).toBe("Mar 4, 2026, 5:06 AM UTC");
  });
});
