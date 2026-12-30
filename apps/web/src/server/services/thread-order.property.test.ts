// Feature: pinpoint-mvp, Property 34: Thread ordering
//
// For any list of Replies with random timestamps (including ties) and IDs, the thread ordering
// function returns them ordered by creation time ascending and then by ID ascending, and returns
// a permutation of the input.
//
// **Validates: Requirements 19.1, 19.4**
//
// The model of ID order compares the 16 bytes of each UUID, which is how PostgreSQL orders the
// `uuid` type, so a pass also shows that orderThread agrees with the database `ORDER BY
// "createdAt", id` for lowercase UUIDs. Property 34 covers the Replies only; the Feedback shown
// above them (Req 19.1) is a rendering concern of the thread views.
import type { ListResponse, ReplyDTO } from "@pinpoint/shared";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { memoryReplyRepo } from "../../../test/helpers/reply-repo";
import type { RouteDeps } from "../http";
import { issueReviewToken } from "../review-token";
import { replyRoutes } from "../routes/replies";
import { orderThread } from "./replies";
import type { ReplyRow } from "./replies";

const secret = "thread-order-property-secret";
const appUrl = "https://app.example.test";
const userId = "11111111-1111-4111-8111-111111111111";
const projectId = "22222222-2222-4222-8222-222222222222";
const feedbackId = "33333333-3333-4333-8333-333333333333";
const otherFeedbackId = "55555555-5555-4555-8555-555555555555";
const site = "https://site.example.test";
const now = new Date("2026-01-01T00:00:00Z");

// ---------------------------------------------------------------------------------------------
// Independent model

/** The 16 bytes of a UUID, as PostgreSQL stores and compares them. */
function uuidBytes(id: string): number[] {
  const hex = id.replace(/-/g, "");
  return Array.from({ length: 16 }, (_, i) => parseInt(hex.slice(2 * i, 2 * i + 2), 16));
}

function compareUuidBytes(a: string, b: string): number {
  const x = uuidBytes(a);
  const y = uuidBytes(b);
  for (let i = 0; i < 16; i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** True when `a` may come before `b`: earlier time, or the same time and an ID not greater. */
function inOrder(a: { createdAt: Date; id: string }, b: { createdAt: Date; id: string }): boolean {
  const ta = a.createdAt.getTime();
  const tb = b.createdAt.getTime();
  return ta < tb || (ta === tb && compareUuidBytes(a.id, b.id) <= 0);
}

function isThreadOrdered(rows: readonly { createdAt: Date; id: string }[]): boolean {
  return rows.every((row, i) => i === 0 || inOrder(rows[i - 1]!, row));
}

const sortedIds = (rows: readonly { id: string }[]) => rows.map((r) => r.id).sort();

// ---------------------------------------------------------------------------------------------
// Generators

/** A few base instants plus small offsets, so equal timestamps are common. */
const createdAt = fc
  .tuple(fc.constantFrom(0, 1, 2), fc.integer({ min: 0, max: 3 }))
  .map(([slot, ms]) => new Date(now.getTime() + slot * 60_000 + ms));

/** Lowercase UUIDs, including ones that share prefixes so ties go deep into the ID. */
const replyId = fc.oneof(
  fc.uuid(),
  fc
    .tuple(fc.constantFrom("00000000", "7fffffff", "ffffffff"), fc.uuid())
    .map(([prefix, u]) => prefix + u.slice(8)),
);

const replies = (feedback: fc.Arbitrary<string>) =>
  fc.uniqueArray(
    fc.record({
      id: replyId,
      feedbackId: feedback,
      authorId: fc.constant(userId),
      body: fc.string({ maxLength: 10 }),
      contentVersion: fc.constant(1),
      editedAt: fc.constant(null),
      createdAt,
      author: fc.record({ name: fc.string({ maxLength: 10 }) }),
    }),
    { selector: (r) => r.id, maxLength: 25 },
  ) as fc.Arbitrary<ReplyRow[]>;

// ---------------------------------------------------------------------------------------------
// Properties

describe("Property 34: Thread ordering", () => {
  it("orderThread returns a sorted permutation, whatever the input order, without mutating", () => {
    fc.assert(
      fc.property(
        replies(fc.constant(feedbackId)).chain((rows) =>
          fc.tuple(fc.constant(rows), fc.shuffledSubarray(rows, { minLength: rows.length })),
        ),
        ([rows, shuffled]) => {
          const snapshot = structuredClone(rows);
          const ordered = orderThread(rows);

          expect(ordered).not.toBe(rows);
          expect(rows).toEqual(snapshot);
          expect(ordered).toHaveLength(rows.length);
          expect(sortedIds(ordered)).toEqual(sortedIds(rows));
          expect(new Set(ordered)).toEqual(new Set(rows));
          expect(isThreadOrdered(ordered)).toBe(true);
          expect(orderThread(shuffled).map((r) => r.id)).toEqual(ordered.map((r) => r.id));
        },
      ),
      { numRuns: 200 },
    );
  });

  it("GET /replies returns the Feedback's Replies in thread order", async () => {
    await fc.assert(
      fc.asyncProperty(
        replies(fc.constantFrom(feedbackId, feedbackId, otherFeedbackId)),
        async (rows) => {
          const repo = memoryReplyRepo([feedbackId, otherFeedbackId]);
          repo.replies.push(...rows);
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
            readResource: async (pid, kind, id) =>
              pid === projectId && kind === "feedback" && id === feedbackId,
            logError: () => undefined,
          };
          const { GET } = replyRoutes(repo, deps);
          const { token } = await issueReviewToken(userId, projectId, now, { secret });
          const res = await GET(
            new Request(`${appUrl}/api/projects/${projectId}/feedback/${feedbackId}/replies`, {
              headers: { authorization: `Bearer ${token}`, origin: site },
            }),
            { params: Promise.resolve({ projectId, feedbackId }) },
          );

          expect(res.status).toBe(200);
          const { items } = (await res.json()) as ListResponse<ReplyDTO>;
          const own = rows.filter((r) => r.feedbackId === feedbackId);
          expect(sortedIds(items)).toEqual(sortedIds(own));
          const asRows = items.map((i) => ({ id: i.id, createdAt: new Date(i.createdAt) }));
          expect(isThreadOrdered(asRows)).toBe(true);
          const byId = new Map(own.map((r) => [r.id, r]));
          for (const item of items) {
            expect(item.createdAt).toBe(byId.get(item.id)?.createdAt.toISOString());
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
