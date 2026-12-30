// Feature: feedback-improvements, Property 12: Filtered lists match the reference model and exclude Deleted_Items
//
// For any generated set of Feedback with random Status, Category, Priority, author, Page and
// deletion state, and for any filter combination including `priority`, the service's filtered
// result (every list page, following `nextCursor` to the end) equals the reference filter over
// the non-deleted items in `(createdAt desc, id desc)` order, and every returned item also
// appears in the unfiltered result for the same Project. Page mode drops Deleted_Items too.
//
// **Validates: Requirements 7.1, 7.3, 13.6, 13.7**
//
// The reference model below is written independently of `matchesFeedbackFilter` and
// `compareFeedbackDesc`. It works on the generated specs (shared labels); the service reads
// stored rows (Prisma enum keys) through the in-memory repository, where deletion state lives on
// the row as `deletedAt`.
import { CATEGORIES, PRIORITIES, STATUSES } from "@pinpoint/shared";
import type { Category, FeedbackDTO, Priority, Status } from "@pinpoint/shared";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { memoryFeedbackRepo } from "../../test/helpers/feedback-repo";
import { toDbCategory, toDbPriority, toDbStatus } from "./enum-map";
import { FEEDBACK_PAGE_SIZE, listPageFeedback, listProjectFeedback } from "./services/feedback";
import type { FeedbackFilter, FeedbackRow } from "./services/feedback";
/** The reader of DTOs; it only decides `canEditMarkup` (annotation-tools Req 17.9). */
const VIEWER = { userId: "viewer", role: "Owner" } as const;

const secret = "feedback-improvements-property-12-secret";
const projectId = "55555555-5555-4555-8555-555555555555";
const otherProjectId = "66666666-6666-4666-8666-666666666666";
const site = "https://site.example.test";

const AUTHORS = [
  "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
];
/** Pages of the Project; the last one never gets Feedback. */
const PAGES = [
  "10000000-0000-4000-8000-000000000001",
  "10000000-0000-4000-8000-000000000002",
  "10000000-0000-4000-8000-000000000003",
];
const OTHER_PAGE = "20000000-0000-4000-8000-000000000001";
const BASE_TIME = Date.parse("2026-01-01T00:00:00Z");
const DELETER = AUTHORS[0] as string;

const pageUrl = (pageId: string) => `${site}/p/${pageId}`;

type Spec = {
  id: string;
  pageId: string;
  authorId: string;
  status: Status;
  category: Category;
  priority: Priority;
  deleted: boolean;
  /** Small range so equal timestamps, ordered by ID, are common. */
  minute: number;
};

const spec = (pageIds: readonly string[]): fc.Arbitrary<Spec> =>
  fc.record({
    id: fc.uuid({ version: 4 }),
    pageId: fc.constantFrom(...pageIds),
    authorId: fc.constantFrom(...AUTHORS),
    status: fc.constantFrom(...STATUSES),
    category: fc.constantFrom(...CATEGORIES),
    priority: fc.constantFrom(...PRIORITIES),
    // Roughly a third deleted, so both states are common.
    deleted: fc.integer({ min: 0, max: 2 }).map((n) => n === 0),
    minute: fc.integer({ min: 0, max: 20 }),
  });

const uniqueById = (arb: fc.Arbitrary<Spec>, maxLength: number) =>
  // `size: "max"` spreads lengths over the whole range, so many runs need several list pages.
  fc.uniqueArray(arb, { maxLength, size: "max", selector: (s) => s.id });

/** Each key present or absent; `authorId` values include ones no Feedback has. */
const filterArb: fc.Arbitrary<FeedbackFilter> = fc.record(
  {
    status: fc.constantFrom(...STATUSES),
    category: fc.constantFrom(...CATEGORIES),
    authorId: fc.oneof(fc.constantFrom(...AUTHORS), fc.uuid({ version: 4 })),
    pageId: fc.constantFrom(...PAGES),
    priority: fc.constantFrom(...PRIORITIES),
  },
  { requiredKeys: [] },
);

/** Independent reference filter on the generated spec. */
function reference(s: Spec, f: FeedbackFilter): boolean {
  if (s.deleted) return false;
  if ("status" in f && f.status !== s.status) return false;
  if ("category" in f && f.category !== s.category) return false;
  if ("authorId" in f && f.authorId !== s.authorId) return false;
  if ("pageId" in f && f.pageId !== s.pageId) return false;
  if ("priority" in f && f.priority !== s.priority) return false;
  return true;
}

/** `(createdAt desc, id desc)`. */
const newestFirst = (a: Spec, b: Spec) =>
  b.minute - a.minute || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
/** `(createdAt asc, id asc)`, the page-mode order. */
const oldestFirst = (a: Spec, b: Spec) => -newestFirst(a, b);

function toRow(s: Spec, pid: string): FeedbackRow {
  const createdAt = new Date(BASE_TIME + s.minute * 60_000);
  return {
    id: s.id,
    pageId: s.pageId,
    authorId: s.authorId,
    title: "t",
    body: "b",
    category: toDbCategory(s.category),
    status: toDbStatus(s.status),
    priority: toDbPriority(s.priority),
    anchor: null,
    environment: null,
    pinNumber: 1,
    contentVersion: 1,
    editedAt: null,
    createdAt,
    resolvedAt: null,
    area: null,
    groupItems: null,
    markupVersion: 1,
    markupEditedAt: null,
    deletedAt: s.deleted ? new Date(createdAt.getTime() + 1_000) : null,
    deletedById: s.deleted ? DELETER : null,
    page: { projectId: pid, canonicalUrl: pageUrl(s.pageId) },
    author: { name: "n" },
  };
}

/** Follows `nextCursor` to the last page and returns every item in order. */
async function collect(
  repo: ReturnType<typeof memoryFeedbackRepo>,
  filter: FeedbackFilter,
): Promise<FeedbackDTO[]> {
  const out: FeedbackDTO[] = [];
  let cursor: string | undefined;
  for (let guard = 0; guard < 100; guard += 1) {
    const page = await listProjectFeedback(
      repo,
      projectId,
      cursor === undefined ? { ...filter } : { ...filter, cursor },
      VIEWER,
      { secret },
    );
    out.push(...page.items);
    if (page.nextCursor === undefined) return out;
    cursor = page.nextCursor;
  }
  throw new Error("pagination did not terminate");
}

function seed(mine: Spec[], foreign: Spec[]) {
  const repo = memoryFeedbackRepo([]);
  repo.pages = [
    ...PAGES.map((id) => ({ id, projectId, canonicalUrl: pageUrl(id) })),
    { id: OTHER_PAGE, projectId: otherProjectId, canonicalUrl: pageUrl(OTHER_PAGE) },
  ];
  const mineIds = new Set(mine.map((s) => s.id));
  repo.feedback = [
    ...mine.map((s) => toRow(s, projectId)),
    // Foreign IDs that collide with this Project's are dropped to keep IDs unique.
    ...foreign.filter((s) => !mineIds.has(s.id)).map((s) => toRow(s, otherProjectId)),
  ];
  return repo;
}

describe("Property 12: Filtered lists match the reference model and exclude Deleted_Items", () => {
  it("list mode equals the reference over non-deleted items, newest first, and is a subset of the unfiltered list", async () => {
    let multiPageRuns = 0;
    let deletedRuns = 0;
    await fc.assert(
      fc.asyncProperty(
        // Up to 160 items so visible results span several 50-item pages.
        uniqueById(spec(PAGES.slice(0, -1)), 160),
        uniqueById(spec([OTHER_PAGE]), 10),
        filterArb,
        async (mine, foreign, filter) => {
          const repo = seed(mine, foreign);

          const filtered = await collect(repo, filter);
          const unfiltered = await collect(repo, {});
          if (unfiltered.length > FEEDBACK_PAGE_SIZE) multiPageRuns += 1;
          if (mine.some((s) => s.deleted)) deletedRuns += 1;

          // Exactly the matching non-deleted items, in (createdAt desc, id desc) order.
          const expected = mine
            .filter((s) => reference(s, filter))
            .sort(newestFirst)
            .map((s) => s.id);
          expect(filtered.map((f) => f.id)).toEqual(expected);

          // Unfiltered is every Visible_Feedback of the Project, in the same order (Req 13.6).
          const visible = mine
            .filter((s) => !s.deleted)
            .sort(newestFirst)
            .map((s) => s.id);
          expect(unfiltered.map((f) => f.id)).toEqual(visible);

          // No Deleted_Item reaches any list response.
          for (const item of [...filtered, ...unfiltered]) {
            expect(item.deletedAt).toBeUndefined();
          }

          // Metamorphic: every filtered item appears, unchanged, in the unfiltered result (Req 7.3).
          const byId = new Map(unfiltered.map((f) => [f.id, f]));
          for (const item of filtered) {
            expect(byId.get(item.id)).toEqual(item);
          }
        },
      ),
      { numRuns: 100 },
    );
    // The generator must exercise cursor following and deleted rows.
    expect(multiPageRuns).toBeGreaterThan(0);
    expect(deletedRuns).toBeGreaterThan(0);
  });

  it("page mode returns the Page's non-deleted Feedback oldest first and no Deleted_Item", async () => {
    await fc.assert(
      fc.asyncProperty(
        uniqueById(spec(PAGES.slice(0, -1)), 60),
        uniqueById(spec([OTHER_PAGE]), 10),
        fc.constantFrom(...PAGES),
        async (mine, foreign, pageId) => {
          const repo = seed(mine, foreign);
          const items = await listPageFeedback(repo, projectId, pageUrl(pageId), VIEWER);
          const expected = mine
            .filter((s) => s.pageId === pageId && !s.deleted)
            .sort(oldestFirst)
            .map((s) => s.id);
          expect(items.map((f) => f.id)).toEqual(expected);
        },
      ),
      { numRuns: 100 },
    );
  });
});
