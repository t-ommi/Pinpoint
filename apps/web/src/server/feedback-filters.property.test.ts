// Feature: pinpoint-mvp, Property 38: Filters match a predicate model and return a subset
//
// For any random set of Feedback across Pages of a Project (including Unlocated_Feedback) and any
// combination of `status`, `category`, `authorId` and `pageId` values, the list-mode result
// (every page, following `nextCursor` to the end) holds exactly the Feedback that satisfy every
// supplied value, and every returned item also appears in the unfiltered result.
//
// **Validates: Requirements 21.1, 21.2, 28.2**
//
// The reference predicate below is written independently of `matchesFeedbackFilter`. It works on
// the generated specs (shared labels), while the service reads stored rows (Prisma enum keys).
import { CATEGORIES, STATUSES } from "@pinpoint/shared";
import type { Anchor, Category, FeedbackDTO, Status } from "@pinpoint/shared";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { memoryFeedbackRepo } from "../../test/helpers/feedback-repo";
import { toDbCategory, toDbStatus } from "./enum-map";
import { FEEDBACK_PAGE_SIZE, listProjectFeedback } from "./services/feedback";
import type { FeedbackFilter, FeedbackRow } from "./services/feedback";

const secret = "feedback-filters-property-secret";
const projectId = "33333333-3333-4333-8333-333333333333";
const otherProjectId = "44444444-4444-4444-8444-444444444444";
/** The DTO viewer; the filters do not depend on it. */
const viewerId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const site = "https://site.example.test";

const validAnchor: Anchor = {
  version: 1,
  tagName: "button",
  selector: "#cta",
  stableAttributes: { id: "cta" },
  ariaLabel: null,
  textExcerpt: "Get started",
  relativeX: 0.5,
  relativeY: 0.25,
  viewportWidth: 1280,
  viewportHeight: 800,
};

/** Stored Anchors: valid, and values the Anchor_Parser rejects (Unlocated_Feedback). */
const storedAnchor = fc.oneof(
  fc.constant<unknown>(validAnchor),
  fc.constant<unknown>(null),
  fc.constant<unknown>({ version: 2, selector: "" }),
  fc.jsonValue(),
);

const AUTHORS = [
  "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
];
/** Pages of the path Project; the last one never gets Feedback. */
const PAGES = [
  "10000000-0000-4000-8000-000000000001",
  "10000000-0000-4000-8000-000000000002",
  "10000000-0000-4000-8000-000000000003",
  "10000000-0000-4000-8000-000000000004",
];
const OTHER_PAGE = "20000000-0000-4000-8000-000000000001";
const BASE_TIME = Date.parse("2026-01-01T00:00:00Z");

type Spec = {
  id: string;
  pageId: string;
  authorId: string;
  status: Status;
  category: Category;
  anchor: unknown;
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
    anchor: storedAnchor,
    minute: fc.integer({ min: 0, max: 20 }),
  });

const uniqueById = (arb: fc.Arbitrary<Spec>, maxLength: number) =>
  // `size: "max"` spreads lengths over the whole range, so many runs need several list pages.
  fc.uniqueArray(arb, { maxLength, size: "max", selector: (s) => s.id });

/** Each key present or absent; values include ones no Feedback has. */
const filterArb: fc.Arbitrary<FeedbackFilter> = fc.record(
  {
    status: fc.constantFrom(...STATUSES),
    category: fc.constantFrom(...CATEGORIES),
    authorId: fc.oneof(fc.constantFrom(...AUTHORS), fc.uuid({ version: 4 })),
    pageId: fc.constantFrom(...PAGES),
  },
  { requiredKeys: [] },
);

/** Independent reference predicate on the generated spec. */
function reference(s: Spec, f: FeedbackFilter): boolean {
  if ("status" in f && f.status !== s.status) return false;
  if ("category" in f && f.category !== s.category) return false;
  if ("authorId" in f && f.authorId !== s.authorId) return false;
  if ("pageId" in f && f.pageId !== s.pageId) return false;
  return true;
}

function toRow(s: Spec, pid: string): FeedbackRow {
  return {
    id: s.id,
    pageId: s.pageId,
    authorId: s.authorId,
    title: "t",
    body: "b",
    category: toDbCategory(s.category),
    status: toDbStatus(s.status),
    priority: "NONE",
    anchor: s.anchor,
    environment: null,
    pinNumber: 1,
    contentVersion: 1,
    editedAt: null,
    createdAt: new Date(BASE_TIME + s.minute * 60_000),
    resolvedAt: null,
    area: null,
    groupItems: null,
    markupVersion: 1,
    markupEditedAt: null,
    page: { projectId: pid, canonicalUrl: `${site}/${s.pageId}` },
    author: { name: "n" },
  };
}

/** Follows `nextCursor` to the last page and returns every item. */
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
      { userId: viewerId, role: "Owner" },
      { secret },
    );
    out.push(...page.items);
    if (page.nextCursor === undefined) return out;
    cursor = page.nextCursor;
  }
  throw new Error("pagination did not terminate");
}

const sortedIds = (ids: Iterable<string>) => [...ids].sort();

describe("Property 38: Filters match a predicate model and return a subset", () => {
  it("collected list-mode results equal the reference predicate and are a subset of the unfiltered list", async () => {
    let multiPageRuns = 0;
    await fc.assert(
      fc.asyncProperty(
        // Up to 130 items so results span several 50-item pages.
        uniqueById(spec(PAGES.slice(0, -1)), 130),
        uniqueById(spec([OTHER_PAGE]), 10),
        filterArb,
        async (mine, foreign, filter) => {
          const repo = memoryFeedbackRepo([]);
          repo.pages = [
            ...PAGES.map((id) => ({ id, projectId, canonicalUrl: `${site}/${id}` })),
            { id: OTHER_PAGE, projectId: otherProjectId, canonicalUrl: `${site}/other` },
          ];
          const mineIds = new Set(mine.map((s) => s.id));
          repo.feedback = [
            ...mine.map((s) => toRow(s, projectId)),
            // Foreign IDs that collide with this Project's are dropped to keep IDs unique.
            ...foreign.filter((s) => !mineIds.has(s.id)).map((s) => toRow(s, otherProjectId)),
          ];

          const filtered = await collect(repo, filter);
          const unfiltered = await collect(repo, {});
          if (unfiltered.length > FEEDBACK_PAGE_SIZE) multiPageRuns += 1;

          const expected = sortedIds(mine.filter((s) => reference(s, filter)).map((s) => s.id));
          const got = filtered.map((f) => f.id);
          // Exactly the matching items, each once.
          expect(sortedIds(got)).toEqual(expected);
          expect(new Set(got).size).toBe(got.length);

          // Unfiltered is the whole Project, including Unlocated_Feedback (Req 28.2).
          expect(sortedIds(unfiltered.map((f) => f.id))).toEqual(sortedIds(mineIds));

          // Subset: every filtered item appears, unchanged, in the unfiltered result.
          const byId = new Map(unfiltered.map((f) => [f.id, f]));
          for (const item of filtered) {
            expect(byId.get(item.id)).toEqual(item);
            expect(
              reference(
                {
                  id: item.id,
                  pageId: item.pageId,
                  authorId: item.authorId,
                  status: item.status,
                  category: item.category,
                  anchor: item.anchor,
                  minute: 0,
                },
                filter,
              ),
            ).toBe(true);
          }
        },
      ),
      { numRuns: 100 },
    );
    // The generator must actually exercise cursor following.
    expect(multiPageRuns).toBeGreaterThan(0);
  });
});
