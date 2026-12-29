// Feature: annotation-tools, Property 19: Markup `PATCH` permission matrix
//
// For any Role, author flag and body shape from the `PATCH` table, the API returns 403 exactly
// when the body has a non-null `area` or a `group` key and `canEditMarkup(role, isAuthor)` is
// false. On 403 no field changes. The `canEditMarkup` DTO field equals the same function.
//
// **Validates: Requirements 6.5, 10.1, 16.12, 17.1, 17.9**
//
// Requests run through the real `defineRoute` pipeline with a real Review_Token, against the
// in-memory Feedback repository. The body shapes are the Markup rows of the design's `PATCH`
// table: `anchor` only (Legacy_Widget), `anchor` with `area: null`, and `anchor` with a non-null
// `area` and/or a `group` key (Group or null), each Markup body with the stored
// `expectedMarkupVersion`, so no 409 interferes. A missing Feedback gives 404 for every Role and
// body, before the 403 (mvp Req 6.13).
import { ROLES, canEditMarkup } from "@pinpoint/shared";
import type { Anchor, AreaV1, FeedbackDTO, GroupV1, Role } from "@pinpoint/shared";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { anchorArb } from "../../../../../packages/shared/test/arbitraries/anchor";
import { areaArb } from "../../../../../packages/shared/test/arbitraries/area";
import { groupItemArb } from "../../../../../packages/shared/test/arbitraries/group";
import { memoryFeedbackItemReader, memoryFeedbackRepo } from "../../../test/helpers/feedback-repo";
import { unlimitedRateLimiter } from "../../../test/helpers/rate-limiter";
import { toDbRole } from "../enum-map";
import type { RouteDeps } from "../http";
import { issueReviewToken } from "../review-token";
import { toFeedbackDTO } from "../services/feedback";
import type { FeedbackRow } from "../services/feedback";
import { feedbackItemRoutes } from "./feedback";

const secret = "markup-permission-property-secret";
const appUrl = "https://app.example.test";
const principalId = "11111111-1111-4111-8111-111111111111";
const otherAuthorId = "44444444-4444-4444-8444-444444444444";
const projectId = "22222222-2222-4222-8222-222222222222";
const pageId = "33333333-3333-4333-8333-333333333333";
const missingId = "66666666-6666-4666-8666-666666666666";
const site = "https://site.example.test";
const now = new Date("2026-06-01T12:00:00Z");

/**
 * Groups of 1 to 3 items. The permission rule reads only whether the `group` key is present, and
 * three items with Areas of at most `MAX_AREA_BYTES` keep every body under `MAX_BODY_BYTES`.
 */
const smallGroupArb: fc.Arbitrary<GroupV1> = fc
  .array(groupItemArb, { minLength: 1, maxLength: 3 })
  .map((items): GroupV1 => ({ version: 1, items }));

/** A stored Feedback with or without Markup, at any Markup_Version. */
const storedArb = fc.record({
  id: fc.uuid({ version: 4 }),
  anchor: anchorArb,
  area: fc.option(areaArb, { nil: null }),
  groupItems: fc.option(smallGroupArb, { nil: null }),
  markupVersion: fc.integer({ min: 1, max: 9 }),
  markupEditedAt: fc.option(fc.constant(new Date("2026-05-20T10:30:00Z")), { nil: null }),
});

/** `absent` leaves the key out of the body; `null` and a value send it. */
type KeyChoice<T> = { kind: "absent" } | { kind: "null" } | { kind: "value"; value: T };
const keyChoiceArb = <T>(valueArb: fc.Arbitrary<T>): fc.Arbitrary<KeyChoice<T>> =>
  fc.oneof(
    fc.constant<KeyChoice<T>>({ kind: "absent" }),
    fc.constant<KeyChoice<T>>({ kind: "null" }),
    valueArb.map((value): KeyChoice<T> => ({ kind: "value", value })),
  );

/** The Markup body shapes of the `PATCH` table, every one with an Anchor. */
const bodyShapeArb = fc.record({
  anchor: anchorArb,
  area: keyChoiceArb<AreaV1>(areaArb),
  group: keyChoiceArb<GroupV1>(smallGroupArb),
});
type BodyShape = { anchor: Anchor; area: KeyChoice<AreaV1>; group: KeyChoice<GroupV1> };

function keyValue<T>(choice: KeyChoice<T>): T | null {
  return choice.kind === "value" ? choice.value : null;
}

/** The wire body; `expectedMarkupVersion` is sent with any `area` or `group` key (Req 20.5). */
function bodyOf(shape: BodyShape, version: number): Record<string, unknown> {
  const body: Record<string, unknown> = { anchor: shape.anchor };
  if (shape.area.kind !== "absent") body.area = keyValue(shape.area);
  if (shape.group.kind !== "absent") body.group = keyValue(shape.group);
  if (shape.area.kind !== "absent" || shape.group.kind !== "absent") {
    body.expectedMarkupVersion = version;
  }
  return body;
}

/** The rule under test: a non-null `area` or any `group` key needs `canEditMarkup`. */
function needsMarkupPermission(shape: BodyShape): boolean {
  return shape.area.kind === "value" || shape.group.kind !== "absent";
}

type Stored = typeof storedArb extends fc.Arbitrary<infer T> ? T : never;

function storedRow(stored: Stored, isAuthor: boolean): FeedbackRow {
  return {
    id: stored.id,
    pageId,
    authorId: isAuthor ? principalId : otherAuthorId,
    title: "Hero spacing",
    body: "Too much padding.",
    category: "DESIGN",
    status: "OPEN",
    anchor: stored.anchor,
    createdAt: new Date("2026-05-01T08:00:00Z"),
    resolvedAt: null,
    priority: "NONE",
    environment: null,
    pinNumber: 1,
    contentVersion: 1,
    editedAt: null,
    area: stored.area,
    groupItems: stored.groupItems,
    markupVersion: stored.markupVersion,
    markupEditedAt: stored.markupEditedAt,
    page: { projectId, canonicalUrl: `${site}/` },
    author: { name: isAuthor ? "Pat Principal" : "Ada Author" },
  };
}

function setup(row: FeedbackRow, role: Role) {
  const repo = memoryFeedbackRepo([{ id: projectId, baseUrl: `${site}/`, allowedOrigins: [] }]);
  repo.pages.push({ id: pageId, projectId, canonicalUrl: `${site}/` });
  repo.feedback.push(structuredClone(row));
  const deps: Partial<RouteDeps> = {
    rateLimit: unlimitedRateLimiter,
    now: () => now,
    appUrl: () => appUrl,
    reviewTokenSecret: () => secret,
    readProjectOrigins: async (pid) =>
      pid === projectId ? { baseUrl: `${site}/`, allowedOrigins: [] } : null,
    readMembership: async (pid, uid) =>
      pid === projectId && uid === principalId
        ? { role: toDbRole(role), project: { id: projectId, archivedAt: null } }
        : null,
    readResource: async (pid, kind, id) =>
      kind === "feedback" && repo.feedback.some((f) => f.id === id && f.page.projectId === pid),
    // The item guard of the feedback-improvements routes (Req 16.3).
    readItem: memoryFeedbackItemReader(repo),
    logError: () => undefined,
  };
  return { repo, routes: feedbackItemRoutes(repo, deps) };
}

async function patch(
  handler: ReturnType<typeof setup>["routes"]["PATCH"],
  feedbackId: string,
  body: unknown,
) {
  const { token } = await issueReviewToken(principalId, projectId, now, { secret });
  const req = new Request(`${appUrl}/api/projects/${projectId}/feedback/${feedbackId}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${token}`, origin: site, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return handler(req, { params: Promise.resolve({ projectId, feedbackId }) });
}

const roleArb = fc.constantFrom<Role>(...ROLES);

describe("Property 19: Markup `PATCH` permission matrix", () => {
  it("returns 403 exactly when the body needs Markup permission the principal lacks", async () => {
    await fc.assert(
      fc.asyncProperty(
        roleArb,
        fc.boolean(),
        storedArb,
        bodyShapeArb,
        async (role, isAuthor, stored, shape) => {
          const row = storedRow(stored, isAuthor);
          const { repo, routes } = setup(row, role);
          const allowed = canEditMarkup(role, isAuthor);
          const body = bodyOf(shape, row.markupVersion);

          const res = await patch(routes.PATCH, row.id, body);
          const json = (await res.json()) as FeedbackDTO & { error?: { code: string } };

          if (needsMarkupPermission(shape) && !allowed) {
            expect(res.status).toBe(403);
            expect(json.error?.code).toBe("forbidden");
            // No field changed and nothing reached the write.
            expect(repo.updates).toEqual([]);
            expect(repo.feedback).toEqual([row]);
            return;
          }

          // Anchor-only and `area: null` bodies are open to every Role (Req 17.9).
          expect(res.status).toBe(200);
          expect(repo.updates).toHaveLength(1);
          expect(repo.feedback[0]?.markupVersion).toBe(row.markupVersion + 1);
          // The DTO field uses the same rule as the check (Req 17.1, 17.9).
          expect(json.canEditMarkup).toBe(allowed);
          // `area` is always in the response, for every Role (Req 6.5).
          expect(json).toHaveProperty("area");
          const expectedArea = shape.area.kind === "value" ? shape.area.value : null;
          expect(json.area).toEqual(expectedArea);
        },
      ),
      { numRuns: 200 },
    );
  });

  it("the DTO `canEditMarkup` equals canEditMarkup(role, isAuthor) for any stored Feedback", () => {
    fc.assert(
      fc.property(roleArb, fc.boolean(), storedArb, (role, isAuthor, stored) => {
        const row = storedRow(stored, isAuthor);
        const dto = toFeedbackDTO(row, { userId: principalId, role });
        expect(dto.canEditMarkup).toBe(canEditMarkup(role, isAuthor));
        expect(dto.area).toEqual(row.area);
      }),
      { numRuns: 100 },
    );
  });

  it("a missing Feedback is 404 before 403 for every Role and body shape", async () => {
    await fc.assert(
      fc.asyncProperty(
        roleArb,
        fc.boolean(),
        storedArb,
        bodyShapeArb,
        async (role, isAuthor, stored, shape) => {
          const row = storedRow(stored, isAuthor);
          const { repo, routes } = setup(row, role);

          const res = await patch(routes.PATCH, missingId, bodyOf(shape, row.markupVersion));

          expect(res.status).toBe(404);
          expect(repo.updates).toEqual([]);
          expect(repo.feedback).toEqual([row]);
        },
      ),
      { numRuns: 100 },
    );
  });
});
