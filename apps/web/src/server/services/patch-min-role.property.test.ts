// Feature: pinpoint-mvp, Property 36: PATCH minimum Role depends on the Status field
//
// For any PATCH body, `minRoleForPatch(body)` is Member when the body contains `status` and
// Reviewer when it contains only `anchor`; so for any Reviewer request containing `status`, the
// access decision is 403 and the Feedback is unchanged.
//
// **Validates: Requirements 20.5, 28.5**
//
// The route half runs the real `feedbackItemRoutes` PATCH handler (real `defineRoute` pipeline,
// real Review_Token); Memberships and Feedback are in memory.
import { ROLES, STATUSES, roleMeets } from "@pinpoint/shared";
import type { Anchor, Role, Status } from "@pinpoint/shared";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { memoryFeedbackItemReader, memoryFeedbackRepo } from "../../../test/helpers/feedback-repo";
import { toDbRole, toDbStatus } from "../enum-map";
import type { RouteDeps } from "../http";
import { unlimitedRateLimiter } from "../../../test/helpers/rate-limiter";
import { issueReviewToken } from "../review-token";
import { feedbackItemRoutes } from "../routes/feedback";
import { createFeedback, minRoleForPatch, operationForPatch } from "./feedback";

const secret = "patch-min-role-property-secret";
const appUrl = "https://app.example.test";
const userId = "11111111-1111-4111-8111-111111111111";
const projectId = "22222222-2222-4222-8222-222222222222";
const site = "https://site.example.test";
const created = new Date("2026-01-01T00:00:00Z");
const now = new Date("2026-01-02T03:04:05Z");

const baseAnchor: Anchor = {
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

const fraction = fc.double({ min: 0, max: 1, noNaN: true }).map((n) => (Object.is(n, -0) ? 0 : n));

/** Valid Anchors that differ from the stored one in selector and position. */
const anchorArb: fc.Arbitrary<Anchor> = fc
  .record({
    selector: fc.constantFrom("#cta", "main > a.signup", "nav li:nth-of-type(2) > a"),
    relativeX: fraction,
    relativeY: fraction,
  })
  .map((v) => ({ ...baseAnchor, ...v }));

type PatchBody = { status?: Status; anchor?: Anchor };

/** Valid PATCH bodies: `status`, `anchor` or both, never empty. */
const patchBodyArb: fc.Arbitrary<PatchBody> = fc
  .record({ status: fc.constantFrom(...STATUSES), anchor: anchorArb }, { requiredKeys: [] })
  .filter((b) => b.status !== undefined || b.anchor !== undefined);

/** Reference model: the body's minimum Role (design "PATCH feedback"). */
const modelMinRole = (body: PatchBody): Role => ("status" in body ? "Member" : "Reviewer");

describe("Property 36: PATCH minimum Role depends on the Status field", () => {
  it("minRoleForPatch matches the reference model", () => {
    fc.assert(
      fc.property(patchBodyArb, (body) => {
        expect(minRoleForPatch(body)).toBe(modelMinRole(body));
        expect(operationForPatch(body)).toBe(
          "status" in body ? "feedback.status" : "feedback.reattach",
        );
      }),
      { numRuns: 100 },
    );
  });

  it("PATCH succeeds iff the caller's Role meets the model, else 403 with no write", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...ROLES),
        fc.constantFrom(...STATUSES),
        patchBodyArb,
        async (role, storedStatus, body) => {
          const repo = memoryFeedbackRepo(
            [{ id: projectId, baseUrl: `${site}/`, allowedOrigins: [] }],
            { [userId]: "Pat Caller" },
            () => created,
          );
          const feedback = await createFeedback(
            repo,
            { userId, projectId, role },
            {
              pageUrl: `${site}/pricing`,
              title: "Clipped",
              body: "Label cut off",
              category: "Bug",
              priority: "Medium",
              anchor: baseAnchor,
            },
          );
          const stored = repo.feedback[0];
          if (stored === undefined) throw new Error("Feedback was not stored");
          stored.status = toDbStatus(storedStatus);
          stored.resolvedAt = storedStatus === "Resolved" ? created : null;
          const before = structuredClone(repo.feedback);

          const deps: Partial<RouteDeps> = {
            rateLimit: unlimitedRateLimiter,
            now: () => now,
            appUrl: () => appUrl,
            reviewTokenSecret: () => secret,
            readProjectOrigins: async (pid) =>
              pid === projectId ? { baseUrl: `${site}/`, allowedOrigins: [] } : null,
            readMembership: async (pid, uid) =>
              pid === projectId && uid === userId
                ? { role: toDbRole(role), project: { id: projectId, archivedAt: null } }
                : null,
            readResource: async (pid, kind, id) =>
              kind === "feedback" &&
              repo.feedback.some((f) => f.id === id && f.page.projectId === pid),
            readItem: memoryFeedbackItemReader(repo),
            logError: () => undefined,
          };
          const { PATCH } = feedbackItemRoutes(repo, deps);
          const { token } = await issueReviewToken(userId, projectId, now, { secret });
          const res = await PATCH(
            new Request(`${appUrl}/api/projects/${projectId}/feedback/${feedback.id}`, {
              method: "PATCH",
              headers: {
                authorization: `Bearer ${token}`,
                origin: site,
                "content-type": "application/json",
              },
              body: JSON.stringify(body),
            }),
            { params: Promise.resolve({ projectId, feedbackId: feedback.id }) },
          );

          if (roleMeets(role, modelMinRole(body))) {
            expect(res.status).toBe(200);
            const dto = (await res.json()) as { status: Status; anchor: unknown };
            expect(dto.status).toBe(body.status ?? storedStatus);
            expect(dto.anchor).toEqual(body.anchor ?? baseAnchor);
          } else {
            expect(res.status).toBe(403);
            const err = (await res.json()) as { error: { code: string } };
            expect(err.error.code).toBe("forbidden");
            expect(repo.updates).toHaveLength(0);
            expect(repo.feedback).toEqual(before);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
