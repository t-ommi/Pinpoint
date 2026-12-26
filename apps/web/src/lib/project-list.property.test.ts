// Feature: pinpoint-mvp, Property 43: Project list and search
//
// **Validates: Requirements 5.8, 24.1, 24.2**
import type { Role } from "@pinpoint/shared";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  buildProjectList,
  filterProjects,
  type ProjectListItem,
  type ProjectListMembership,
  type ProjectListProject,
} from "./project-list";

const RUNS = { numRuns: 200 };

const USERS = ["u1", "u2", "u3"];
const ROLES: Role[] = ["Owner", "Member", "Reviewer"];

// Few characters with case variants, so equal-ignoring-case names and substring hits are common.
const nameChars = fc.constantFrom(..."aAbBcCzZ 1-");
const projectName = fc.oneof(
  fc.string({ unit: nameChars, minLength: 1, maxLength: 8 }),
  fc.string({ minLength: 1, maxLength: 8 }),
);
const baseUrl = fc.oneof(
  fc
    .string({ unit: fc.constantFrom(..."abcAB"), minLength: 1, maxLength: 6 })
    .map((host) => `https://${host}.example.com`),
  fc.webUrl(),
);

const projects: fc.Arbitrary<ProjectListProject[]> = fc.uniqueArray(
  fc.record({
    id: fc.string({ unit: fc.constantFrom(..."0123456789abcdef"), minLength: 1, maxLength: 4 }),
    name: projectName,
    baseUrl,
    archivedAt: fc.option(fc.date({ noInvalidDate: true }), { nil: null }),
    openCount: fc.nat({ max: 50 }),
  }),
  { selector: (p) => p.id, maxLength: 12 },
);

/** Projects plus Memberships that are unique per (User, Project), as the database enforces. */
const world = projects.chain((ps) =>
  fc
    .uniqueArray(
      fc.record({
        projectId: ps.length > 0 ? fc.constantFrom(...ps.map((p) => p.id)) : fc.constant("none"),
        userId: fc.constantFrom(...USERS),
        role: fc.constantFrom(...ROLES),
      }),
      { selector: (m) => `${m.userId}\u0000${m.projectId}`, maxLength: ps.length > 0 ? 30 : 0 },
    )
    .map((memberships: ProjectListMembership[]) => ({ projects: ps, memberships })),
);

/** Reference model of the `/projects` list, written independently of the implementation. */
function referenceList(
  userId: string,
  ps: readonly ProjectListProject[],
  ms: readonly ProjectListMembership[],
  archived: boolean,
): ProjectListItem[] {
  const rows = ps.flatMap((p) => {
    const m = ms.find((x) => x.userId === userId && x.projectId === p.id);
    const isArchived = p.archivedAt instanceof Date;
    if (!m || isArchived !== archived) return [];
    return [{ id: p.id, name: p.name, baseUrl: p.baseUrl, role: m.role, openCount: p.openCount }];
  });
  const key = (r: ProjectListItem) => [r.name.toLowerCase(), r.id] as const;
  return rows.sort((a, b) => {
    const [an, ai] = key(a);
    const [bn, bi] = key(b);
    if (an < bn) return -1;
    if (an > bn) return 1;
    return ai < bi ? -1 : ai > bi ? 1 : 0;
  });
}

function containsIgnoringCase(haystack: string, needle: string): boolean {
  const h = haystack.toLowerCase();
  for (let i = 0; i + needle.length <= h.length; i++) {
    if (h.slice(i, i + needle.length) === needle) return true;
  }
  return false;
}

/** Reference model of the search: trimmed, case-insensitive substring on name or Base_URL. */
function referenceFilter<T extends { name: string; baseUrl: string }>(
  list: T[],
  query: string,
): T[] {
  const needle = query.replace(/^\s+|\s+$/g, "").toLowerCase();
  if (needle.length === 0) return list.slice();
  return list.filter(
    (item) => containsIgnoringCase(item.name, needle) || containsIgnoringCase(item.baseUrl, needle),
  );
}

const whitespace = fc.string({ unit: fc.constantFrom(" ", "\t", "\n", "\u00a0"), maxLength: 3 });

/** Search text that is often a substring of some item, with random case flips and padding. */
function queryFor(list: ProjectListItem[]): fc.Arbitrary<string> {
  const sources = list.flatMap((i) => [i.name, i.baseUrl]);
  const fromItems =
    sources.length === 0
      ? fc.constant("")
      : fc
          .tuple(fc.constantFrom(...sources), fc.nat(), fc.nat(), fc.boolean())
          .map(([s, a, b, upper]) => {
            const start = a % s.length;
            const end = start + 1 + (b % (s.length - start));
            const sub = s.slice(start, end);
            return upper ? sub.toUpperCase() : sub;
          });
  return fc
    .tuple(whitespace, fc.oneof(fromItems, fc.string({ maxLength: 6 }), whitespace), whitespace)
    .map(([pre, core, post]) => `${pre}${core}${post}`);
}

describe("Property 43: Project list and search", () => {
  it("lists exactly the User's Projects for the archived filter, sorted by name", () => {
    fc.assert(
      fc.property(world, fc.constantFrom(...USERS), fc.boolean(), (w, userId, archived) => {
        const actual = buildProjectList(
          userId,
          w.projects,
          w.memberships,
          archived ? { archived: true } : {},
        );
        expect(actual).toEqual(referenceList(userId, w.projects, w.memberships, archived));
      }),
      RUNS,
    );
  });

  it("splits the User's Projects into disjoint active and archived lists", () => {
    fc.assert(
      fc.property(world, fc.constantFrom(...USERS), (w, userId) => {
        const active = buildProjectList(userId, w.projects, w.memberships);
        const archived = buildProjectList(userId, w.projects, w.memberships, { archived: true });
        const memberOf = new Set(
          w.memberships.filter((m) => m.userId === userId).map((m) => m.projectId),
        );
        const ids = [...active, ...archived].map((i) => i.id).sort();
        expect(ids).toEqual([...memberOf].sort());
        expect(
          active.every((i) => w.projects.find((p) => p.id === i.id)?.archivedAt === null),
        ).toBe(true);
      }),
      RUNS,
    );
  });

  it("search returns the reference subset in list order, and is idempotent", () => {
    fc.assert(
      fc.property(
        world.chain((w) => {
          const list = buildProjectList("u1", w.projects, w.memberships);
          return fc.tuple(fc.constant(list), queryFor(list));
        }),
        ([list, query]) => {
          const result = filterProjects(list, query);
          expect(result).toEqual(referenceFilter(list, query));
          // Subset that keeps list order.
          let cursor = 0;
          for (const item of result) {
            cursor = list.indexOf(item, cursor);
            expect(cursor).toBeGreaterThanOrEqual(0);
            cursor++;
          }
          expect(filterProjects(result, query)).toEqual(result);
          if (query.trim() === "") expect(result).toEqual(list);
        },
      ),
      RUNS,
    );
  });

  it("search ignores surrounding whitespace and ASCII letter case", () => {
    const asciiQuery = fc.string({ unit: fc.constantFrom(..."aAbBcCzZ-.:/e"), maxLength: 5 });
    fc.assert(
      fc.property(world, asciiQuery, whitespace, whitespace, (w, q, pre, post) => {
        const list = buildProjectList("u1", w.projects, w.memberships);
        const base = filterProjects(list, q);
        expect(filterProjects(list, `${pre}${q}${post}`)).toEqual(base);
        expect(filterProjects(list, q.toUpperCase())).toEqual(base);
        expect(filterProjects(list, q.toLowerCase())).toEqual(base);
      }),
      RUNS,
    );
  });
});
