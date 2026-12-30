// Feature: pinpoint-mvp, Property 31: Cursor pagination is complete and ordered
//
// For any set of Feedback with random creation timestamps (including ties) and IDs, following
// cursors from the first page to the end returns every Feedback exactly once, each page holds at
// most 50 items, the concatenation is ordered by creation time descending then ID descending, and
// the last page has no cursor. For any cursor modified in any byte or presented for a different
// Project, `decodeCursor` fails.
//
// **Validates: Requirements 17.4, 17.8, 21.1**
//
// Requests run through the real `defineRoute` pipeline with a real Review_Token; Memberships and
// Feedback come from the in-memory repository, which pages with `selectFeedbackPage`.
import { STATUSES } from "@pinpoint/shared";
import type { FeedbackDTO, ListResponse, Status } from "@pinpoint/shared";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { memoryFeedbackRepo } from "../../test/helpers/feedback-repo";
import { MAX_CURSOR_LENGTH, decodeCursor, encodeCursor } from "./cursor";
import { toDbStatus } from "./enum-map";
import type { RouteDeps } from "./http";
import { issueReviewToken } from "./review-token";
import { feedbackCollectionRoutes } from "./routes/feedback";
import { FEEDBACK_PAGE_SIZE } from "./services/feedback";
import type { FeedbackRow } from "./services/feedback";

const secret = "cursor-pagination-property-secret";
const appUrl = "https://app.example.test";
const userId = "11111111-1111-4111-8111-111111111111";
const projectId = "22222222-2222-4222-8222-222222222222";
const otherProjectId = "33333333-3333-4333-8333-333333333333";
const pageIds = ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"];
const otherPageId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const site = "https://site.example.test";
const now = new Date("2026-01-01T00:00:00Z");
const base = now.getTime() - 1_000_000;

type Seed = { id: string; tick: number; ms: number; status: Status; page: number; own: boolean };

function setup(seeds: Seed[]) {
  const repo = memoryFeedbackRepo([]);
  repo.pages = [
    { id: pageIds[0]!, projectId, canonicalUrl: `${site}/a` },
    { id: pageIds[1]!, projectId, canonicalUrl: `${site}/b` },
    { id: otherPageId, projectId: otherProjectId, canonicalUrl: `${site}/c` },
  ];
  repo.feedback = seeds.map((s, i): FeedbackRow => {
    const page = s.own ? repo.pages[s.page]! : repo.pages[2]!;
    return {
      id: s.id,
      pageId: page.id,
      authorId: userId,
      title: "t",
      body: "b",
      category: "BUG",
      status: toDbStatus(s.status),
      priority: "NONE",
      anchor: null,
      environment: null,
      pinNumber: i + 1,
      contentVersion: 1,
      editedAt: null,
      // Few distinct ticks force many ties in createdAt; `ms` adds sub-second variation.
      createdAt: new Date(base + s.tick * 1000 + s.ms),
      resolvedAt: null,
      area: null,
      groupItems: null,
      markupVersion: 1,
      markupEditedAt: null,
      page: { projectId: page.projectId, canonicalUrl: page.canonicalUrl },
      author: { name: "Rita" },
    };
  });
  const deps: Partial<RouteDeps> = {
    now: () => now,
    appUrl: () => appUrl,
    reviewTokenSecret: () => secret,
    readProjectOrigins: async (pid) =>
      pid === projectId ? { baseUrl: `${site}/`, allowedOrigins: [site] } : null,
    readMembership: async (pid, uid) =>
      pid === projectId && uid === userId
        ? { role: "REVIEWER", project: { id: projectId, archivedAt: null } }
        : null,
    readResource: async () => true,
    logError: () => undefined,
  };
  return { repo, GET: feedbackCollectionRoutes(repo, deps, { cursorSecret: () => secret }).GET };
}

const ctx = { params: Promise.resolve({ projectId }) };

async function get(GET: ReturnType<typeof setup>["GET"], params: Record<string, string>) {
  const { token } = await issueReviewToken(userId, projectId, now, { secret });
  const query = new URLSearchParams(params).toString();
  const req = new Request(`${appUrl}/api/projects/${projectId}/feedback?${query}`, {
    headers: { authorization: `Bearer ${token}`, origin: site },
  });
  return GET(req, ctx);
}

const seedArb = (id: string): fc.Arbitrary<Seed> =>
  fc.record({
    id: fc.constant(id),
    tick: fc.integer({ min: 0, max: 4 }),
    ms: fc.constantFrom(0, 0, 0, 1, 999),
    status: fc.constantFrom(...STATUSES),
    page: fc.integer({ min: 0, max: 1 }),
    own: fc.integer({ min: 0, max: 9 }).map((n) => n < 8),
  });

const seedsArb = fc
  .uniqueArray(fc.uuid({ version: 4 }), { minLength: 0, maxLength: 170, size: "max" })
  .chain((ids) => fc.tuple(...ids.map(seedArb)));

const statusFilterArb = fc.option(fc.constantFrom(...STATUSES), { nil: undefined });

/** Expected list order: createdAt descending, then id descending. */
const expectedOrder = (a: FeedbackRow, b: FeedbackRow) =>
  b.createdAt.getTime() - a.createdAt.getTime() || (a.id > b.id ? -1 : a.id < b.id ? 1 : 0);

describe("Property 31: cursor pagination is complete and ordered", () => {
  it("following nextCursor visits every matching Feedback once, in order, in pages of <= 50", async () => {
    await fc.assert(
      fc.asyncProperty(seedsArb, statusFilterArb, async (seeds, status) => {
        const { repo, GET } = setup(seeds);
        const expected = repo.feedback
          .filter((f) => f.page.projectId === projectId)
          .filter((f) => status === undefined || f.status === toDbStatus(status))
          .sort(expectedOrder)
          .map((f) => f.id);

        const visited: FeedbackDTO[] = [];
        let cursor: string | undefined;
        let pages = 0;
        do {
          const params: Record<string, string> = {};
          if (status !== undefined) params.status = status;
          if (cursor !== undefined) params.cursor = cursor;
          const res = await get(GET, params);
          expect(res.status).toBe(200);
          const page = (await res.json()) as ListResponse<FeedbackDTO>;
          expect(page.items.length).toBeLessThanOrEqual(FEEDBACK_PAGE_SIZE);
          if (page.nextCursor !== undefined) {
            // A page with a cursor is full, and the cursor fits the length limit.
            expect(page.items).toHaveLength(FEEDBACK_PAGE_SIZE);
            expect(page.nextCursor.length).toBeLessThanOrEqual(MAX_CURSOR_LENGTH);
          }
          visited.push(...page.items);
          cursor = page.nextCursor;
          pages += 1;
          expect(pages).toBeLessThanOrEqual(Math.ceil(expected.length / FEEDBACK_PAGE_SIZE) + 1);
        } while (cursor !== undefined);

        // Exactly once each, in (createdAt desc, id desc) order, nothing from another Project.
        expect(visited.map((f) => f.id)).toEqual(expected);
        expect(visited.every((f) => f.projectId === projectId)).toBe(true);
        expect(pages).toBe(Math.max(1, Math.ceil(expected.length / FEEDBACK_PAGE_SIZE)));
      }),
      { numRuns: 100 },
    );
  });

  const claimsArb = fc.record({
    id: fc.uuid({ version: 4 }),
    createdAt: fc.integer({ min: 0, max: 4_102_444_800_000 }).map((ms) => new Date(ms)),
  });
  const base64urlChar = fc.constantFrom(
    ..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.=+/".split(""),
  );

  it("rejects a cursor changed in any character, for another Project, or another secret", async () => {
    const { GET } = setup([]);
    const expect400 = async (cursor: string) => {
      const res = await get(GET, { cursor });
      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: { code: string; fields?: string[] } };
      expect(body.error).toMatchObject({ code: "validation_failed", fields: ["cursor"] });
    };

    await fc.assert(
      fc.asyncProperty(
        claimsArb,
        fc.nat(),
        base64urlChar,
        fc.string({ minLength: 1, maxLength: 40 }),
        async (claims, at, replacement, otherSecret) => {
          const cursor = encodeCursor({ pid: projectId, ...claims }, { secret });
          // The untouched cursor decodes back to its position.
          const decoded = decodeCursor(cursor, projectId, { secret });
          expect(decoded).toEqual({ ok: true, value: claims });

          // Any single changed character fails.
          const i = at % cursor.length;
          if (cursor[i] !== replacement) {
            const tampered = cursor.slice(0, i) + replacement + cursor.slice(i + 1);
            expect(decodeCursor(tampered, projectId, { secret }).ok).toBe(false);
            await expect400(tampered);
          }

          // A cursor issued for another Project fails for this one.
          const foreign = encodeCursor({ pid: otherProjectId, ...claims }, { secret });
          expect(decodeCursor(foreign, projectId, { secret })).toEqual({
            ok: false,
            error: { reason: "wrong_project" },
          });
          await expect400(foreign);

          // A cursor signed with another secret fails.
          if (otherSecret !== secret) {
            const forged = encodeCursor({ pid: projectId, ...claims }, { secret: otherSecret });
            expect(decodeCursor(forged, projectId, { secret }).ok).toBe(false);
            await expect400(forged);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
