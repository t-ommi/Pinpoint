// Feature: pinpoint-mvp, Property 37: Reattach changes only the Anchor
//
// For any Feedback and any valid Anchor, `applyReattach(feedback, anchor)` returns a Feedback
// equal to the input in title, body, Category, Status, author, creation timestamp and resolved
// timestamp, with the Anchor replaced by the new one.
//
// **Validates: Requirements 28.5**
//
// The pure half checks `applyReattach` on generated Feedback rows. The route half sends
// `PATCH { anchor }` as a Reviewer through the real `defineRoute` pipeline with a real
// Review_Token, against the in-memory Feedback repository.
import { CATEGORIES, STATUSES, parseAnchorValue, type FeedbackDTO } from "@pinpoint/shared";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { anchorArb } from "../../../../../packages/shared/test/arbitraries/anchor";
import { memoryFeedbackItemReader, memoryFeedbackRepo } from "../../../test/helpers/feedback-repo";
import { toDbCategory, toDbStatus } from "../enum-map";
import type { RouteDeps } from "../http";
import { unlimitedRateLimiter } from "../../../test/helpers/rate-limiter";
import { issueReviewToken } from "../review-token";
import { feedbackItemRoutes } from "../routes/feedback";
import { applyReattach, toFeedbackDTO } from "./feedback";
import type { FeedbackRow } from "./feedback";

const secret = "reattach-property-secret";
const appUrl = "https://app.example.test";
const projectId = "22222222-2222-4222-8222-222222222222";
const pageId = "33333333-3333-4333-8333-333333333333";
const site = "https://site.example.test";
const now = new Date("2026-06-01T12:00:00Z");

const dateArb = fc.date({
  min: new Date("2025-01-01T00:00:00Z"),
  max: new Date("2026-05-31T00:00:00Z"),
  noInvalidDate: true,
});

/** Stored Feedback rows in any Status and Category; resolved timestamp set exactly when Resolved. */
const feedbackRowArb: fc.Arbitrary<FeedbackRow> = fc
  .record({
    id: fc.uuid({ version: 4 }),
    authorId: fc.uuid({ version: 4 }),
    authorName: fc.string({ maxLength: 20 }),
    title: fc.string({ minLength: 1, maxLength: 40 }),
    body: fc.string({ minLength: 1, maxLength: 80 }),
    category: fc.constantFrom(...CATEGORIES),
    status: fc.constantFrom(...STATUSES),
    createdAt: dateArb,
    resolvedAt: dateArb,
    anchor: anchorArb,
  })
  .map((f): FeedbackRow => ({
    id: f.id,
    pageId,
    authorId: f.authorId,
    title: f.title,
    body: f.body,
    category: toDbCategory(f.category),
    status: toDbStatus(f.status),
    priority: "NONE",
    anchor: f.anchor,
    environment: null,
    pinNumber: 1,
    contentVersion: 1,
    editedAt: null,
    createdAt: f.createdAt,
    resolvedAt: f.status === "Resolved" ? f.resolvedAt : null,
    area: null,
    groupItems: null,
    markupVersion: 1,
    markupEditedAt: null,
    page: { projectId, canonicalUrl: `${site}/pricing` },
    author: { name: f.authorName },
  }));

/** Every DTO field except the Anchor. */
function withoutAnchor(dto: FeedbackDTO): Omit<FeedbackDTO, "anchor"> {
  const { anchor: _anchor, ...rest } = dto;
  return rest;
}

describe("Property 37: Reattach changes only the Anchor", () => {
  it("applyReattach replaces the Anchor, keeps every other field and leaves the input alone", () => {
    fc.assert(
      fc.property(feedbackRowArb, anchorArb, (row, anchor) => {
        const before = structuredClone(row);
        const oldAnchor = row.anchor;

        const result = applyReattach(row, anchor);

        expect(result.anchor).toBe(anchor);
        const { anchor: _a, ...rest } = result;
        const { anchor: _b, ...expected } = before;
        expect(rest).toEqual(expected);
        expect(result).not.toBe(row);
        // The input row is not mutated.
        expect(row).toEqual(before);
        expect(row.anchor).toBe(oldAnchor);
      }),
      { numRuns: 100 },
    );
  });

  it("PATCH { anchor } as a Reviewer stores the parsed Anchor and changes nothing else", async () => {
    await fc.assert(
      fc.asyncProperty(feedbackRowArb, anchorArb, async (row, anchor) => {
        const reviewerId = "11111111-1111-4111-8111-111111111111";
        const repo = memoryFeedbackRepo([
          { id: projectId, baseUrl: `${site}/`, allowedOrigins: [] },
        ]);
        repo.pages.push({ id: pageId, projectId, canonicalUrl: row.page.canonicalUrl });
        repo.feedback.push(row);
        const viewer = { userId: reviewerId, role: "Reviewer" } as const;
        const beforeDto = toFeedbackDTO(structuredClone(row), viewer);
        // Every mvp field is unchanged; writing the Anchor increases the Markup_Version
        // (annotation-tools Req 10.5, 20.3).
        const expectedDto = { ...beforeDto, markupVersion: row.markupVersion + 1 };

        const deps: Partial<RouteDeps> = {
          rateLimit: unlimitedRateLimiter,
          now: () => now,
          appUrl: () => appUrl,
          reviewTokenSecret: () => secret,
          readProjectOrigins: async (pid) =>
            pid === projectId ? { baseUrl: `${site}/`, allowedOrigins: [] } : null,
          readMembership: async (pid, uid) =>
            pid === projectId && uid === reviewerId
              ? { role: "REVIEWER", project: { id: projectId, archivedAt: null } }
              : null,
          readResource: async (pid, kind, id) =>
            kind === "feedback" &&
            repo.feedback.some((f) => f.id === id && f.page.projectId === pid),
          readItem: memoryFeedbackItemReader(repo),
          logError: () => undefined,
        };
        const { PATCH } = feedbackItemRoutes(repo, deps);
        const { token } = await issueReviewToken(reviewerId, projectId, now, { secret });
        const wire = JSON.stringify({ anchor });
        const res = await PATCH(
          new Request(`${appUrl}/api/projects/${projectId}/feedback/${row.id}`, {
            method: "PATCH",
            headers: {
              authorization: `Bearer ${token}`,
              origin: site,
              "content-type": "application/json",
            },
            body: wire,
          }),
          { params: Promise.resolve({ projectId, feedbackId: row.id }) },
        );

        expect(res.status).toBe(200);
        const parsed = parseAnchorValue((JSON.parse(wire) as { anchor: unknown }).anchor);
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;

        // The stored row: new Anchor equal to the parsed input, every other field as before.
        expect(repo.feedback).toHaveLength(1);
        const stored = repo.feedback[0];
        expect(stored?.anchor).toEqual(parsed.value);
        expect(withoutAnchor(toFeedbackDTO(stored as FeedbackRow, viewer))).toEqual(
          withoutAnchor(expectedDto),
        );
        // The write carried only the Anchor and no Status precondition.
        expect(repo.updates).toEqual([
          { feedbackId: row.id, expectedStatus: null, update: { anchor: parsed.value } },
        ]);

        // The response DTO matches: same fields, new Anchor.
        const dto = (await res.json()) as FeedbackDTO;
        expect(dto.anchor).toEqual(parsed.value);
        expect(withoutAnchor(dto)).toEqual(withoutAnchor(expectedDto));
      }),
      { numRuns: 100 },
    );
  });
});
