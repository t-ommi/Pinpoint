"use client";

import Link from "next/link";
import { useState } from "react";

import { FormField } from "@/components/form-field";
import { Text } from "@/components/text";
import { EmptyState, FilteredEmptyState } from "@/components/ui-state";
import { PROJECT_SEARCH_MAX_LENGTH, filterProjects } from "@/lib/project-list";
import type { ProjectListItem } from "@/lib/project-list";
import { cn } from "@/lib/utils";

/**
 * The `/projects` list with the active/archived filter and the search field. Search runs on the
 * loaded list with `filterProjects` (Req 24.2); the archived filter is a query parameter, so the
 * server loads the matching Projects (Req 5.8). All text, Project names included, is React text.
 */
export function ProjectList({
  items,
  archived,
}: {
  items: readonly ProjectListItem[];
  archived: boolean;
}) {
  const [query, setQuery] = useState("");
  const shown = filterProjects(items, query);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-4">
        <div className="min-w-64 flex-1">
          <FormField
            name="project-search"
            label="Search projects"
            type="search"
            maxLength={PROJECT_SEARCH_MAX_LENGTH}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <nav aria-label="Project filter" className="flex gap-1">
          <FilterLink href="/projects" current={!archived}>
            Active
          </FilterLink>
          <FilterLink href="/projects?archived=true" current={archived}>
            Archived
          </FilterLink>
        </nav>
      </div>

      {items.length === 0 ? (
        archived ? (
          <EmptyState itemType="archived projects" role={null} />
        ) : (
          <EmptyState
            itemType="projects"
            role={null}
            description="Create a project for the website you want to review."
            actions={[{ label: "New project", href: "/projects/new" }]}
          />
        )
      ) : shown.length === 0 ? (
        <FilteredEmptyState itemType="project" onClearFilters={() => setQuery("")} />
      ) : (
        <ul className="flex flex-col divide-y rounded-lg border">
          {shown.map((item) => (
            <li key={item.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 p-4">
              <div className="flex min-w-0 flex-1 flex-col">
                <Link
                  href={`/projects/${item.id}`}
                  className="truncate font-medium underline-offset-4 hover:underline"
                >
                  <Text value={item.name} />
                </Link>
                <span className="truncate text-sm text-muted-foreground">{item.baseUrl}</span>
              </div>
              <span className="text-sm text-muted-foreground">{item.role}</span>
              <span className="text-sm">{`${item.openCount} open`}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function FilterLink({
  href,
  current,
  children,
}: {
  href: string;
  current: boolean;
  children: string;
}) {
  return (
    <Link
      href={href}
      aria-current={current ? "page" : undefined}
      className={cn(
        "rounded-md border px-3 py-1.5 text-sm",
        current ? "bg-primary text-primary-foreground" : "hover:bg-muted",
      )}
    >
      {children}
    </Link>
  );
}
