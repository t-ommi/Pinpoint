// Feature: annotation-tools, Property 21: Stale versions never write
//
// For any stored Feedback with version v and any Markup `PATCH` with `expectedMarkupVersion` e,
// the request is applied if and only if e = v. Otherwise it returns 409 with `current` equal to
// the stored Feedback, and no field changes.
//
// **Validates: Requirements 20.6, 20.7**
//
// Runs `patchFeedback` against the in-memory repository, whose `updateFeedback` puts the
// expected Markup_Version in the same match condition as the Prisma `WHERE`. The viewer can
// always edit Markup, so the permission check never decides the outcome.
import { CATEGORIES, ROLES, STATUSES, canEditMarkup } from "@pinpoint/shared";
import type { Role } from "@pinpoint/shared";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { anchorArb } from "../../../../../packages/shared/test/arbitraries/anchor";
import { areaArb } from "../../../../../packages/shared/test/arbitraries/area";
import { groupArb } from "../../../../../packages/shared/test/arbitraries/group";
import { memoryFeedbackRepo } from "../../../test/helpers/feedback-repo";
import { fromDbStatus, toDbCategory, toDbStatus } from "../enum-map";
import { MarkupConflict } from "../errors";
import { applyStatusChange, patchFeedback, toFeedbackDTO } from "./feedback";
import type { FeedbackRow, PatchActor, TriagePatchRequest } from "./feedback";

const projectId = "22222222-2222-4222-8222-222222222222";
const pageId = "33333333-3333-4333-8333-333333333333";
const site = "https://site.example.test";
const now = new Date("2026-06-01T12:00:00Z");
const MAX_VERSION = 1000;

const dateArb = fc.date({
  min: new Date("2025-01-01T00:00:00Z"),
  max: new Date("2026-05-31T00:00:00Z"),
  noInvalidDate: true,
});

/** Stored Feedback at any Markup_Version, with or without an Area, Group_Items and an edit time. */
const storedRowArb: fc.Arbitrary<FeedbackRow> = fc
  .record({
    id: fc.uuid({ version: 4 }),
    authorId: fc.uuid({ version: 4 }),
    title: fc.string({ minLength: 1, maxLength: 40 }),
    body: fc.string({ minLength: 1, maxLength: 80 }),
    category: fc.constantFrom(...CATEGORIES),
    status: fc.constantFrom(...STATUSES),
    createdAt: dateArb,
    resolvedAt: dateArb,
    anchor: anchorArb,
    area: fc.option(areaArb, { nil: null }),
    groupItems: fc.option(groupArb, { nil: null }),
    markupVersion: fc.integer({ min: 1, max: MAX_VERSION }),
    markupEditedAt: fc.option(dateArb, { nil: null }),
  })
  .map((f): FeedbackRow => ({
    id: f.id,
    pageId,
    authorId: f.authorId,
    title: f.title,
    body: f.body,
    category: toDbCategory(f.category),
    status: toDbStatus(f.status),
    anchor: f.anchor,
    createdAt: f.createdAt,
    resolvedAt: f.status === "Resolved" ? f.resolvedAt : null,
    priority: "NONE",
    environment: null,
    pinNumber: 1,
    contentVersion: 1,
    editedAt: null,
    area: f.area,
    groupItems: f.groupItems,
    markupVersion: f.markupVersion,
    markupEditedAt: f.markupEditedAt,
    page: { projectId, canonicalUrl: `${site}/pricing` },
    author: { name: "Ada Author" },
  }));

/** Markup `PATCH` bodies without the version: `anchor` with `area`, `group` or both, maybe `status`. */
const markupBodyArb: fc.Arbitrary<Omit<TriagePatchRequest, "expectedMarkupVersion">> = fc
  .record({
    anchor: anchorArb,
    keys: fc.constantFrom("area", "group", "both"),
    area: fc.option(areaArb, { nil: null }),
    group: fc.option(groupArb, { nil: null }),
    status: fc.option(fc.constantFrom(...STATUSES), { nil: undefined }),
  })
  .map(({ anchor, keys, area, group, status }) => ({
    anchor,
    ...(keys !== "group" ? { area } : {}),
    ...(keys !== "area" ? { group } : {}),
    ...(status !== undefined ? { status } : {}),
  }));

/** A viewer who may edit the Markup of `row`: an Owner or Member, or the author in any Role. */
const viewerArb = (row: FeedbackRow): fc.Arbitrary<PatchActor> =>
  fc
    .record({ role: fc.constantFrom<Role>(...ROLES), isAuthor: fc.boolean() })
    .filter(({ role, isAuthor }) => canEditMarkup(role, isAuthor))
    .map(({ role, isAuthor }) => ({
      role,
      userId: isAuthor ? row.authorId : "44444444-4444-4444-8444-444444444444",
      archived: false,
    }));

/** The stored version half the time, any other valid version otherwise. */
const expectedVersionArb = (v: number): fc.Arbitrary<number> =>
  fc.oneof(
    fc.constant(v),
    fc.integer({ min: 1, max: MAX_VERSION + 1 }).filter((e) => e !== v),
  );

const caseArb = storedRowArb.chain((row) =>
  fc.record({
    row: fc.constant(row),
    viewer: viewerArb(row),
    body: markupBodyArb,
    expected: expectedVersionArb(row.markupVersion),
  }),
);

function setup(row: FeedbackRow) {
  const repo = memoryFeedbackRepo([{ id: projectId, baseUrl: `${site}/`, allowedOrigins: [] }]);
  repo.pages.push({ id: pageId, projectId, canonicalUrl: row.page.canonicalUrl });
  repo.feedback.push(structuredClone(row));
  return repo;
}

/** The row the Markup `PATCH` model expects after an applied request. */
function appliedRow(before: FeedbackRow, input: TriagePatchRequest): FeedbackRow {
  const state = { status: fromDbStatus(before.status), resolvedAt: before.resolvedAt };
  const next = input.status === undefined ? state : applyStatusChange(state, input.status, now);
  return {
    ...before,
    status: toDbStatus(next.status),
    resolvedAt: next.resolvedAt,
    anchor: input.anchor,
    area: input.area ?? null,
    groupItems: input.group !== undefined ? input.group : before.groupItems,
    markupVersion: before.markupVersion + 1,
    markupEditedAt: now,
  };
}

describe("Property 21: Stale versions never write", () => {
  it("applies a Markup PATCH exactly when expectedMarkupVersion equals the stored version", async () => {
    await fc.assert(
      fc.asyncProperty(caseArb, async ({ row, viewer, body, expected }) => {
        const repo = setup(row);
        const input: TriagePatchRequest = { ...body, expectedMarkupVersion: expected };

        const outcome = await patchFeedback(repo, projectId, row.id, input, now, viewer).then(
          (dto) => ({ ok: true as const, dto }),
          (error: unknown) => ({ ok: false as const, error }),
        );

        // The version was always part of the write condition.
        expect(repo.updates.map((u) => u.expectedMarkupVersion)).toEqual([expected]);

        if (expected === row.markupVersion) {
          expect(outcome.ok).toBe(true);
          const after = appliedRow(row, input);
          expect(repo.feedback).toEqual([after]);
          if (outcome.ok) expect(outcome.dto).toEqual(toFeedbackDTO(after, viewer));
        } else {
          expect(outcome.ok).toBe(false);
          if (outcome.ok) return;
          expect(outcome.error).toBeInstanceOf(MarkupConflict);
          const conflict = outcome.error as MarkupConflict;
          expect(conflict.status).toBe(409);
          expect(conflict.code).toBe("markup_conflict");
          expect(conflict.current).toEqual(toFeedbackDTO(row, viewer));
          // No field changed.
          expect(repo.feedback).toEqual([row]);
        }
      }),
      { numRuns: 100 },
    );
  });

  it("of two concurrent Markup PATCHes with the stored version, exactly one writes", async () => {
    await fc.assert(
      fc.asyncProperty(
        storedRowArb.chain((row) =>
          fc.record({
            row: fc.constant(row),
            viewer: viewerArb(row),
            first: markupBodyArb,
            second: markupBodyArb,
          }),
        ),
        async ({ row, viewer, first, second }) => {
          const repo = setup(row);
          const v = row.markupVersion;
          const results = await Promise.allSettled([
            patchFeedback(
              repo,
              projectId,
              row.id,
              { ...first, expectedMarkupVersion: v },
              now,
              viewer,
            ),
            patchFeedback(
              repo,
              projectId,
              row.id,
              { ...second, expectedMarkupVersion: v },
              now,
              viewer,
            ),
          ]);

          const fulfilled = results.filter((r) => r.status === "fulfilled");
          const rejected = results.filter((r) => r.status === "rejected");
          expect(fulfilled).toHaveLength(1);
          expect(rejected).toHaveLength(1);

          // The winner's write is the stored state, and the loser's 409 carries it.
          const winner = results[0]?.status === "fulfilled" ? first : second;
          const after = appliedRow(row, { ...winner, expectedMarkupVersion: v });
          expect(repo.feedback).toEqual([after]);
          const reason = (rejected[0] as PromiseRejectedResult).reason as unknown;
          expect(reason).toBeInstanceOf(MarkupConflict);
          expect((reason as MarkupConflict).current).toEqual(toFeedbackDTO(after, viewer));
        },
      ),
      { numRuns: 100 },
    );
  });
});
