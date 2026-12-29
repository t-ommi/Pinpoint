"use client";
// Dashboard feedback list (Req 21.3, 21.6, 21.7, 24.4). The Server Component page reads the
// filters from the URL and passes the first page of results. A filter change writes the new
// query string with `router.replace`, so the page renders again with the API result for the new
// filters. "Load more" follows `nextCursor` with the same filters.
import { CATEGORIES, PRIORITIES, STATUSES } from "@pinpoint/shared";
import type { FeedbackDTO, ListResponse, Role } from "@pinpoint/shared";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { EditedMarker } from "@/components/feedback/edited-marker";
import { Text } from "@/components/text";
import { Button } from "@/components/ui/button";
import {
  CategoryBadge,
  EmptyState,
  ErrorState,
  FilteredEmptyState,
  LoadingState,
  PriorityBadge,
  StatusBadge,
  fetchJson,
  useRequest,
} from "@/components/ui-state";
import {
  filtersToQuery,
  formatTimestamp,
  groupByPage,
  hasActiveFilters,
  threadHref,
  type FeedbackFilters,
  type FilterKey,
} from "@/lib/feedback-query";
import { AnnotationBadges } from "./annotation-badges";

export type FilterOption = { id: string; label: string };

export type FeedbackBrowserProps = {
  projectId: string;
  role: Role;
  filters: FeedbackFilters;
  initial: ListResponse<FeedbackDTO>;
  authors: readonly FilterOption[];
  pages: readonly FilterOption[];
};

function FilterSelect({
  name,
  label,
  value,
  options,
  onChange,
}: {
  name: FilterKey;
  label: string;
  value: string | undefined;
  options: readonly FilterOption[];
  onChange: (value: string | undefined) => void;
}) {
  const id = `filter-${name}`;
  return (
    // max-w-full and w-full keep a select with long Page URLs inside narrow viewports (Req 29.7).
    <div className="flex min-w-40 max-w-full flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <select
        id={id}
        name={name}
        value={value ?? ""}
        onChange={(event) => onChange(event.target.value === "" ? undefined : event.target.value)}
        className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm focus-visible:border-ring"
      >
        <option value="">All</option>
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}

const STATUS_OPTIONS: readonly FilterOption[] = STATUSES.map((s) => ({ id: s, label: s }));
const CATEGORY_OPTIONS: readonly FilterOption[] = CATEGORIES.map((c) => ({ id: c, label: c }));
const PRIORITY_OPTIONS: readonly FilterOption[] = PRIORITIES.map((p) => ({ id: p, label: p }));

export function FeedbackBrowser({
  projectId,
  role,
  filters,
  initial,
  authors,
  pages,
}: FeedbackBrowserProps) {
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();
  const [items, setItems] = useState<FeedbackDTO[]>(initial.items);
  const [nextCursor, setNextCursor] = useState(initial.nextCursor);

  const more = useRequest(async (signal, cursor: string) => {
    const query = filtersToQuery(filters);
    const params = new URLSearchParams(query);
    params.set("cursor", cursor);
    return (await fetchJson(`/api/projects/${projectId}/feedback?${params.toString()}`, {
      signal,
    })) as ListResponse<FeedbackDTO>;
  });

  const applyFilters = (next: FeedbackFilters) => {
    const query = filtersToQuery(next);
    startTransition(() => {
      router.replace(query === "" ? pathname : `${pathname}?${query}`, { scroll: false });
    });
  };
  const setFilter = (key: FilterKey, value: string | undefined) => {
    const next: FeedbackFilters = { ...filters };
    if (value === undefined) delete next[key];
    else (next as Record<FilterKey, string>)[key] = value;
    applyFilters(next);
  };

  const loadMore = async () => {
    if (nextCursor === undefined) return;
    const result = await more.run(nextCursor);
    if (result?.status !== "success") return;
    setItems((prev) => [...prev, ...result.data.items]);
    setNextCursor(result.data.nextCursor);
  };

  const filtered = hasActiveFilters(filters);
  // Authors and Pages may be filtered by a value that no longer has a named option.
  const withSelected = (options: readonly FilterOption[], value: string | undefined) =>
    value === undefined || options.some((o) => o.id === value)
      ? options
      : [...options, { id: value, label: value }];

  let content;
  if (pending) {
    content = <LoadingState label="Feedback" />;
  } else if (items.length === 0) {
    content = filtered ? (
      <FilteredEmptyState onClearFilters={() => applyFilters({})} />
    ) : (
      <EmptyState
        itemType="Feedback"
        role={role}
        description="Feedback left on your site with the widget or in the review workspace appears here."
        actions={[
          {
            label: "Open review workspace",
            href: `/projects/${projectId}/review`,
            op: "feedback.create",
          },
        ]}
      />
    );
  } else {
    content = (
      <div className="flex flex-col gap-6">
        {groupByPage(items).map((group) => (
          <section key={group.canonicalUrl} aria-label={group.canonicalUrl}>
            <h2 className="mb-2 break-all text-sm font-semibold text-muted-foreground">
              {group.canonicalUrl}
            </h2>
            <ul className="flex flex-col divide-y rounded-lg border">
              {group.items.map((item) => (
                <li key={item.id} className="flex flex-col gap-1.5 p-3">
                  <Link
                    href={threadHref(projectId, item.id)}
                    className="font-medium wrap-anywhere hover:underline"
                  >
                    <Text value={item.title} />
                  </Link>
                  <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                    <CategoryBadge category={item.category} />
                    <StatusBadge status={item.status} />
                    <PriorityBadge priority={item.priority} />
                    <AnnotationBadges feedback={item} />
                    <Text value={item.authorName} />
                    <time dateTime={item.createdAt}>{formatTimestamp(item.createdAt)}</time>
                    <EditedMarker contentVersion={item.contentVersion} editedAt={item.editedAt} />
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ))}
        {more.state.status === "error" ? (
          <ErrorState message={more.state.error.message} onRetry={() => void loadMore()} />
        ) : null}
        {nextCursor !== undefined ? (
          more.state.status === "loading" ? (
            <LoadingState label="more Feedback" />
          ) : (
            <Button type="button" variant="outline" className="self-start" onClick={loadMore}>
              Load more
            </Button>
          )
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <form
        aria-label="Feedback filters"
        className="flex flex-wrap items-end gap-4"
        onSubmit={(event) => event.preventDefault()}
      >
        <FilterSelect
          name="status"
          label="Status"
          value={filters.status}
          options={STATUS_OPTIONS}
          onChange={(v) => setFilter("status", v)}
        />
        <FilterSelect
          name="category"
          label="Category"
          value={filters.category}
          options={CATEGORY_OPTIONS}
          onChange={(v) => setFilter("category", v)}
        />
        <FilterSelect
          name="priority"
          label="Priority"
          value={filters.priority}
          options={PRIORITY_OPTIONS}
          onChange={(v) => setFilter("priority", v)}
        />
        <FilterSelect
          name="authorId"
          label="Author"
          value={filters.authorId}
          options={withSelected(authors, filters.authorId)}
          onChange={(v) => setFilter("authorId", v)}
        />
        <FilterSelect
          name="pageId"
          label="Page"
          value={filters.pageId}
          options={withSelected(pages, filters.pageId)}
          onChange={(v) => setFilter("pageId", v)}
        />
        {filtered ? (
          <Button type="button" variant="ghost" onClick={() => applyFilters({})}>
            Clear filters
          </Button>
        ) : null}
      </form>
      {content}
    </div>
  );
}
