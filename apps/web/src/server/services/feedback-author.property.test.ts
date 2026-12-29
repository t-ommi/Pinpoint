// Feature: pinpoint-mvp, Property 10: Author always comes from the principal
//
// For any Feedback creation input, including inputs that carry arbitrary `authorId` or `author`
// values, the record passed to the repository has `authorId` equal to the principal's User ID,
// and the returned DTO names that User as the author.
//
// **Validates: Requirements 6.9**
//
// This file covers Feedback; the Reply half of Property 10 is in replies-author.property.test.ts.
// The route half runs the real `defineRoute` pipeline with a real Review_Token; Memberships and
// Feedback are in memory.
import { CATEGORIES, SELECTABLE_PRIORITIES, type Anchor, type FeedbackDTO } from "@pinpoint/shared";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { memoryFeedbackRepo } from "../../../test/helpers/feedback-repo";
import type { RouteDeps } from "../http";
import { unlimitedRateLimiter } from "../../../test/helpers/rate-limiter";
import { issueReviewToken } from "../review-token";
import { feedbackCollectionRoutes } from "../routes/feedback";
import { createFeedback } from "./feedback";
import type { CreateFeedbackRequest } from "./feedback";

const secret = "feedback-author-property-secret";
const appUrl = "https://app.example.test";
const projectId = "22222222-2222-4222-8222-222222222222";
const site = "https://site.example.test";
const now = new Date("2026-01-01T00:00:00Z");

const anchor: Anchor = {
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

/** Values a client might put in an author field: other User IDs, objects, junk. */
const authorValue = fc.oneof(
  fc.uuid(),
  fc.record({ id: fc.uuid(), name: fc.string() }),
  fc.jsonValue(),
);

/** The two author keys the body schema accepts and drops, each present or absent. */
const authorKeys = fc.record({ authorId: authorValue, author: authorValue }, { requiredKeys: [] });

/** Author-like keys outside the schema, which the strict body schema must reject. */
const otherAuthorKeys = fc.dictionary(
  fc.constantFrom("authorName", "userId", "createdBy", "ownerId", "author_id", "principal"),
  authorValue,
  { maxKeys: 3 },
);

const baseBody = fc.record({
  pageUrl: fc.constantFrom(`${site}/`, `${site}/pricing?utm_source=x#top`, `${site}/a/b`),
  title: fc.string({ minLength: 1, maxLength: 40 }).filter((s) => s.trim().length > 0),
  body: fc.string({ minLength: 1, maxLength: 80 }).filter((s) => s.trim().length > 0),
  category: fc.constantFrom(...CATEGORIES),
  priority: fc.constantFrom(...SELECTABLE_PRIORITIES),
});

const principal = fc.record({
  userId: fc.uuid({ version: 4 }),
  name: fc.string({ maxLength: 20 }),
});

function repoFor(userId: string, name: string) {
  return memoryFeedbackRepo(
    [{ id: projectId, baseUrl: `${site}/`, allowedOrigins: [site] }],
    { [userId]: name },
    () => now,
  );
}

describe("Property 10: Author always comes from the principal", () => {
  it("createFeedback stores and returns the actor's User ID whatever the input carries", async () => {
    await fc.assert(
      fc.asyncProperty(
        principal,
        baseBody,
        authorKeys,
        otherAuthorKeys,
        async (who, base, author, other) => {
          const repo = repoFor(who.userId, who.name);
          // The service type has no author keys; a caller passing them anyway must not win.
          const input = { ...other, ...author, ...base, anchor } as CreateFeedbackRequest;
          const dto = await createFeedback(
            repo,
            { userId: who.userId, projectId, role: "Reviewer" },
            input,
          );

          expect(repo.created).toHaveLength(1);
          expect(repo.created[0]?.authorId).toBe(who.userId);
          expect(Object.keys(repo.created[0] ?? {})).not.toContain("author");
          expect(dto.authorId).toBe(who.userId);
          expect(dto.authorName).toBe(who.name);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("POST /feedback authors the Feedback as the Bearer token's User", async () => {
    await fc.assert(
      fc.asyncProperty(
        principal,
        baseBody,
        authorKeys,
        otherAuthorKeys,
        async (who, base, author, other) => {
          const repo = repoFor(who.userId, who.name);
          const deps: Partial<RouteDeps> = {
            rateLimit: unlimitedRateLimiter,
            now: () => now,
            appUrl: () => appUrl,
            reviewTokenSecret: () => secret,
            readProjectOrigins: async (pid) =>
              pid === projectId ? { baseUrl: `${site}/`, allowedOrigins: [site] } : null,
            readMembership: async (pid, uid) =>
              pid === projectId && uid === who.userId
                ? { role: "REVIEWER", project: { id: projectId, archivedAt: null } }
                : null,
            logError: () => undefined,
          };
          const { POST } = feedbackCollectionRoutes(repo, deps);
          const { token } = await issueReviewToken(who.userId, projectId, now, { secret });
          const res = await POST(
            new Request(`${appUrl}/api/projects/${projectId}/feedback`, {
              method: "POST",
              headers: {
                authorization: `Bearer ${token}`,
                origin: site,
                "content-type": "application/json",
              },
              body: JSON.stringify({ ...other, ...author, ...base, anchor }),
            }),
            { params: Promise.resolve({ projectId }) },
          );

          if (Object.keys(other).length > 0) {
            // Unknown author-like keys fail the strict schema, so nothing is written at all.
            expect(res.status).toBe(400);
            expect(repo.transactions).toBe(0);
            expect(repo.created).toHaveLength(0);
            return;
          }
          expect(res.status).toBe(201);
          const dto = (await res.json()) as FeedbackDTO;
          expect(repo.created.map((r) => r.authorId)).toEqual([who.userId]);
          expect(Object.keys(repo.created[0] ?? {})).not.toContain("author");
          expect(dto.authorId).toBe(who.userId);
          expect(dto.authorName).toBe(who.name);
        },
      ),
      { numRuns: 100 },
    );
  });
});
