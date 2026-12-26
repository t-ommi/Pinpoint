// Project list on `/projects` (design "Dashboard and Review_Workspace pages"; Req 5.8, 24.1,
// 24.2). Pure functions, so the page and the property test (Property 43) use the same code.
import type { Role } from "@pinpoint/shared";

/** A stored Project with its number of Open Feedback items. */
export type ProjectListProject = {
  id: string;
  name: string;
  baseUrl: string;
  archivedAt: Date | null;
  openCount: number;
};

export type ProjectListMembership = { projectId: string; userId: string; role: Role };

/** One row of the `/projects` list. */
export type ProjectListItem = {
  id: string;
  name: string;
  baseUrl: string;
  role: Role;
  openCount: number;
};

export type ProjectListOptions = {
  /** List only archived Projects instead of only active ones (Req 5.8). Defaults to false. */
  archived?: boolean;
};

/** Case-insensitive name order, ties broken by ID so the order is stable. */
export function compareProjectItems(a: ProjectListItem, b: ProjectListItem): number {
  const an = a.name.toLowerCase();
  const bn = b.name.toLowerCase();
  if (an !== bn) return an < bn ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * The Projects where `userId` holds a Membership, with that User's Role, active Projects by
 * default or archived ones with `archived` (Req 5.8), sorted by name case-insensitively
 * (Req 24.1).
 */
export function buildProjectList(
  userId: string,
  projects: readonly ProjectListProject[],
  memberships: readonly ProjectListMembership[],
  options: ProjectListOptions = {},
): ProjectListItem[] {
  const archived = options.archived === true;
  const roles = new Map<string, Role>();
  for (const m of memberships) if (m.userId === userId) roles.set(m.projectId, m.role);
  const items: ProjectListItem[] = [];
  for (const p of projects) {
    const role = roles.get(p.id);
    if (role === undefined || (p.archivedAt !== null) !== archived) continue;
    items.push({ id: p.id, name: p.name, baseUrl: p.baseUrl, role, openCount: p.openCount });
  }
  return items.sort(compareProjectItems);
}

/** Longest search text the search field accepts (Req 24.2). */
export const PROJECT_SEARCH_MAX_LENGTH = 100;

/**
 * The items whose name or Base_URL contains the trimmed `query` as a case-insensitive
 * substring, in list order. An empty or whitespace-only query returns the full list (Req 24.2).
 */
export function filterProjects<T extends { name: string; baseUrl: string }>(
  list: readonly T[],
  query: string,
): T[] {
  const needle = query.trim().toLowerCase();
  if (needle === "") return [...list];
  return list.filter(
    (item) =>
      item.name.toLowerCase().includes(needle) || item.baseUrl.toLowerCase().includes(needle),
  );
}
