// Pure helpers for the Dashboard feedback page (design "Dashboard and Review_Workspace pages";
// Req 21.3, 21.7, 24.4, 24.5). No React, no DOM, no server code: the Server Component page, the
// Client Components and the property tests (Properties 39 and 44) all import these.
import { CategorySchema, PrioritySchema, StatusSchema, UuidSchema } from "@pinpoint/shared";
import type { Category, Priority, Status } from "@pinpoint/shared";

/** The list-mode filters of `GET /api/projects/:projectId/feedback`. A missing key is cleared. */
export type FeedbackFilters = {
  status?: Status;
  category?: Category;
  priority?: Priority;
  authorId?: string;
  pageId?: string;
};

/** Filter keys in query-string order. Each is also the API query parameter name (Req 21.3). */
export const FILTER_KEYS = ["status", "category", "priority", "authorId", "pageId"] as const;
export type FilterKey = (typeof FILTER_KEYS)[number];

const FILTER_SCHEMAS = {
  status: StatusSchema,
  category: CategorySchema,
  priority: PrioritySchema,
  authorId: UuidSchema,
  pageId: UuidSchema,
} as const;

/**
 * The query string for `filters`, without a leading `?`. Each set filter is written under its
 * API parameter name; a cleared filter has no key (Req 21.3). Empty when no filter is set.
 */
export function filtersToQuery(filters: FeedbackFilters): string {
  const params = new URLSearchParams();
  for (const key of FILTER_KEYS) {
    const value = filters[key];
    if (value !== undefined) params.set(key, value);
  }
  return params.toString();
}

/** Query input: a query string (with or without `?`), `URLSearchParams`, or Next `searchParams`. */
export type QueryInput =
  string | URLSearchParams | Readonly<Record<string, string | readonly string[] | undefined>>;

function valuesOf(input: QueryInput, key: string): readonly string[] {
  if (typeof input === "string") return new URLSearchParams(input).getAll(key);
  if (input instanceof URLSearchParams) return input.getAll(key);
  const value = input[key];
  if (value === undefined) return [];
  return typeof value === "string" ? [value] : value;
}

/**
 * The filters in a page URL query (Req 21.7). A parameter that is missing, repeated or not a
 * valid value for its filter is treated as cleared; other parameters are ignored.
 */
export function queryToFilters(input: QueryInput): FeedbackFilters {
  const filters: FeedbackFilters = {};
  for (const key of FILTER_KEYS) {
    const values = valuesOf(input, key);
    if (values.length !== 1) continue;
    const parsed = FILTER_SCHEMAS[key].safeParse(values[0]);
    if (parsed.success) (filters as Record<FilterKey, string>)[key] = parsed.data;
  }
  return filters;
}

/** True when at least one filter is set. */
export function hasActiveFilters(filters: FeedbackFilters): boolean {
  return FILTER_KEYS.some((key) => filters[key] !== undefined);
}

/** The Feedback fields grouping reads. `FeedbackDTO` satisfies it. */
export type GroupableFeedback = {
  id: string;
  pageId: string;
  canonicalUrl: string;
  createdAt: string;
};

export type PageGroup<T extends GroupableFeedback> = {
  canonicalUrl: string;
  pageId: string;
  items: T[];
};

const compareCodeUnits = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Groups Feedback under the Canonical_URL of its Page (Req 24.4): groups sorted by Canonical_URL
 * ascending in code-unit order, Feedback within a group newest first, then by ID descending for
 * equal times. Every input item appears in exactly one group; the input is not changed.
 */
export function groupByPage<T extends GroupableFeedback>(items: readonly T[]): PageGroup<T>[] {
  const groups = new Map<string, PageGroup<T>>();
  for (const item of items) {
    let group = groups.get(item.canonicalUrl);
    if (group === undefined) {
      group = { canonicalUrl: item.canonicalUrl, pageId: item.pageId, items: [] };
      groups.set(item.canonicalUrl, group);
    }
    group.items.push(item);
  }
  const sorted = [...groups.values()].sort((a, b) =>
    compareCodeUnits(a.canonicalUrl, b.canonicalUrl),
  );
  for (const group of sorted) {
    group.items.sort((a, b) => {
      const byTime = Date.parse(b.createdAt) - Date.parse(a.createdAt);
      return byTime !== 0 ? byTime : compareCodeUnits(b.id, a.id);
    });
  }
  return sorted;
}

/** Query parameter names the Review_Workspace reads when opened from a thread (Req 24.5). */
export const REVIEW_PAGE_PARAM = "page";
export const REVIEW_THREAD_PARAM = "thread";

/**
 * The Review_Workspace link for a thread: the iframe loads `canonicalUrl` and the sidebar selects
 * `feedbackId` (Req 24.5).
 */
export function reviewWorkspaceHref(
  projectId: string,
  canonicalUrl: string,
  feedbackId: string,
): string {
  const params = new URLSearchParams();
  params.set(REVIEW_PAGE_PARAM, canonicalUrl);
  params.set(REVIEW_THREAD_PARAM, feedbackId);
  return `/projects/${encodeURIComponent(projectId)}/review?${params.toString()}`;
}

const TIMESTAMP_FORMAT = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

/**
 * A creation timestamp as display text. Formatted in UTC with a fixed locale, so the server
 * render and the browser hydration produce the same text.
 */
export function formatTimestamp(iso: string): string {
  const time = Date.parse(iso);
  return Number.isNaN(time) ? iso : `${TIMESTAMP_FORMAT.format(time)} UTC`;
}

/** The Dashboard thread route for one Feedback. */
export function threadHref(projectId: string, feedbackId: string): string {
  return `/projects/${encodeURIComponent(projectId)}/feedback/${encodeURIComponent(feedbackId)}`;
}
