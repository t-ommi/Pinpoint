// Feature: pinpoint-mvp, Property 35: resolvedAt is set exactly when Resolved
//
// For any starting Feedback state that satisfies the invariant and any sequence of Status
// changes with increasing server times, after each `applyStatusChange` the resolved timestamp
// is non-null exactly when the Status is Resolved; a change into Resolved sets it to that
// request's time; a change out of Resolved sets it to null; and a change to the current Status
// leaves Status and resolved timestamp unchanged.
//
// **Validates: Requirements 20.1, 20.2, 20.3, 20.4, 20.8**
//
// The route half runs the real `defineRoute` pipeline for `PATCH feedback` with a real
// Review_Token; Memberships and Feedback are in memory. The in-memory repository also enforces
// the database CHECK constraint on every write.
import { STATUSES, type Anchor, type FeedbackDTO, type Status } from "@pinpoint/shared";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { memoryFeedbackItemReader, memoryFeedbackRepo } from "../../../test/helpers/feedback-repo";
import { toDbStatus } from "../enum-map";
import type { RouteDeps } from "../http";
import { unlimitedRateLimiter } from "../../../test/helpers/rate-limiter";
import { issueReviewToken } from "../review-token";
import { feedbackItemRoutes } from "../routes/feedback";
import { applyStatusChange, createFeedback } from "./feedback";
import type { StatusState } from "./feedback";

const RESOLVED = STATUSES[2];

const secret = "resolved-at-property-secret";
const appUrl = "https://app.example.test";
const userId = "11111111-1111-4111-8111-111111111111";
const projectId = "22222222-2222-4222-8222-222222222222";
const site = "https://site.example.test";
const start = new Date("2026-01-01T00:00:00Z");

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

const status = fc.constantFrom<Status>(...STATUSES);

/** A starting state that satisfies the invariant; a Resolved one was resolved before `start`. */
const initialState: fc.Arbitrary<StatusState> = status.chain((s) =>
  s === RESOLVED
    ? fc
        .integer({ min: 1, max: 86_400 })
        .map((ago) => ({ status: s, resolvedAt: new Date(start.getTime() - ago * 1000) }))
    : fc.constant<StatusState>({ status: s, resolvedAt: null }),
);

/** Status changes with strictly increasing server times (whole-second steps, under an hour). */
const changes = fc.array(
  fc.record({ next: status, stepSeconds: fc.integer({ min: 1, max: 60 }) }),
  { minLength: 1, maxLength: 30 },
);

function timeline(steps: { next: Status; stepSeconds: number }[]) {
  let t = start.getTime();
  return steps.map(({ next, stepSeconds }) => {
    t += stepSeconds * 1000;
    return { next, now: new Date(t) };
  });
}

/** The expected state after one change, written from the requirements. */
function expectedAfter(before: StatusState, next: Status, now: Date): StatusState {
  if (next === before.status) return before; // Req 20.8
  return { status: next, resolvedAt: next === RESOLVED ? now : null }; // Req 20.2, 20.3
}

function holdsInvariant(state: { status: Status; resolvedAt: unknown }): boolean {
  return (state.status === RESOLVED) === (state.resolvedAt !== null); // Req 20.4
}

describe("Property 35: resolvedAt is set exactly when Resolved", () => {
  it("applyStatusChange keeps the invariant over any sequence of Status changes", () => {
    fc.assert(
      fc.property(initialState, changes, (initial, steps) => {
        let state = initial;
        for (const { next, now } of timeline(steps)) {
          const before = state;
          state = applyStatusChange(before, next, now);
          expect(state).toEqual(expectedAfter(before, next, now));
          expect(holdsInvariant(state)).toBe(true);
          if (next === before.status) expect(state).toBe(before);
        }
      }),
      { numRuns: 200 },
    );
  });

  it("PATCH feedback keeps the invariant in the response and in storage", async () => {
    await fc.assert(
      fc.asyncProperty(initialState, changes, async (initial, steps) => {
        let clock = start;
        const repo = memoryFeedbackRepo(
          [{ id: projectId, baseUrl: `${site}/`, allowedOrigins: [] }],
          { [userId]: "Mia Member" },
          () => start,
        );
        const deps: Partial<RouteDeps> = {
          rateLimit: unlimitedRateLimiter,
          now: () => clock,
          appUrl: () => appUrl,
          reviewTokenSecret: () => secret,
          readProjectOrigins: async (pid) =>
            pid === projectId ? { baseUrl: `${site}/`, allowedOrigins: [] } : null,
          readMembership: async (pid, uid) =>
            pid === projectId && uid === userId
              ? { role: "MEMBER", project: { id: projectId, archivedAt: null } }
              : null,
          readResource: async (pid, kind, id) =>
            kind === "feedback" &&
            repo.feedback.some((f) => f.id === id && f.page.projectId === pid),
          readItem: memoryFeedbackItemReader(repo),
          logError: () => undefined,
        };
        const created = await createFeedback(
          repo,
          { userId, projectId, role: "Member" },
          {
            pageUrl: `${site}/pricing`,
            title: "Clipped",
            body: "Cut off",
            category: "Bug",
            priority: "Medium",
            anchor,
          },
        );
        // Put the stored Feedback in the generated starting state.
        const row = repo.feedback[0];
        if (row === undefined) throw new Error("feedback not created");
        row.status = toDbStatus(initial.status);
        row.resolvedAt = initial.resolvedAt;

        const { PATCH } = feedbackItemRoutes(repo, deps);
        let state: StatusState = initial;
        for (const { next, now } of timeline(steps)) {
          clock = now;
          const { token } = await issueReviewToken(userId, projectId, now, { secret });
          const res = await PATCH(
            new Request(`${appUrl}/api/projects/${projectId}/feedback/${created.id}`, {
              method: "PATCH",
              headers: {
                authorization: `Bearer ${token}`,
                origin: site,
                "content-type": "application/json",
              },
              body: JSON.stringify({ status: next }),
            }),
            { params: Promise.resolve({ projectId, feedbackId: created.id }) },
          );
          expect(res.status).toBe(200);

          state = expectedAfter(state, next, now);
          const dto = (await res.json()) as FeedbackDTO;
          expect(dto.status).toBe(state.status);
          expect(dto.resolvedAt).toBe(state.resolvedAt?.toISOString() ?? null);
          expect(holdsInvariant(dto)).toBe(true);

          const stored = repo.feedback[0];
          expect(stored?.status).toBe(toDbStatus(state.status));
          expect(stored?.resolvedAt).toEqual(state.resolvedAt);
        }
      }),
      { numRuns: 100 },
    );
  });
});
