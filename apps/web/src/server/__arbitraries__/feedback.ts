// fast-check arbitraries for stored Feedback rows and Content_Edit requests, shared by the
// feedback-improvements property tests.
import { CATEGORIES, PRIORITIES, STATUSES } from "@pinpoint/shared";
import type { Category } from "@pinpoint/shared";
import fc from "fast-check";
import { toDbCategory, toDbPriority, toDbStatus } from "../enum-map";
import type { ContentEdit, FeedbackRow } from "../services/feedback";

/** A stored Feedback with the soft-delete fields (Req 10). */
export type FeedbackRowWithDeletion = FeedbackRow & {
  deletedAt: Date | null;
  deletedById: string | null;
};

const date = fc.date({
  min: new Date("2025-01-01T00:00:00Z"),
  max: new Date("2027-01-01T00:00:00Z"),
  noInvalidDate: true,
});

export const categoryArb: fc.Arbitrary<Category> = fc.constantFrom(...CATEGORIES);

const titleArb = fc.string({ minLength: 1, maxLength: 120 });
const bodyArb = fc.string({ minLength: 1, maxLength: 500 });

const anchorArb = fc.record({
  version: fc.constant(1),
  tagName: fc.constantFrom("button", "a", "div", "img"),
  selector: fc.string({ minLength: 1, maxLength: 40 }),
  stableAttributes: fc.dictionary(fc.string({ minLength: 1, maxLength: 10 }), fc.string()),
  ariaLabel: fc.option(fc.string(), { nil: null }),
  textExcerpt: fc.option(fc.string({ maxLength: 80 }), { nil: null }),
  relativeX: fc.double({ min: 0, max: 1, noNaN: true }),
  relativeY: fc.double({ min: 0, max: 1, noNaN: true }),
  viewportWidth: fc.integer({ min: 320, max: 3840 }),
  viewportHeight: fc.integer({ min: 240, max: 2160 }),
});

const environmentArb = fc.option(
  fc.record({
    userAgent: fc.string({ maxLength: 80 }),
    viewportWidth: fc.integer({ min: 320, max: 3840 }),
    viewportHeight: fc.integer({ min: 240, max: 2160 }),
    devicePixelRatio: fc.constantFrom(1, 1.5, 2, 3),
  }),
  { nil: null },
);

/** Any stored Feedback row, including deleted rows and rows edited before. */
export const feedbackRowArb: fc.Arbitrary<FeedbackRowWithDeletion> = fc
  .record({
    id: fc.uuid(),
    pageId: fc.uuid(),
    authorId: fc.uuid(),
    title: titleArb,
    body: bodyArb,
    category: categoryArb.map(toDbCategory),
    status: fc.constantFrom(...STATUSES),
    priority: fc.constantFrom(...PRIORITIES).map(toDbPriority),
    anchor: anchorArb,
    environment: environmentArb,
    pinNumber: fc.integer({ min: 1, max: 10_000 }),
    contentVersion: fc.integer({ min: 1, max: 1_000 }),
    editedAt: fc.option(date, { nil: null }),
    createdAt: date,
    resolvedAt: date,
    area: fc.constant(null),
    groupItems: fc.constant(null),
    markupVersion: fc.integer({ min: 1, max: 1_000 }),
    markupEditedAt: fc.option(date, { nil: null }),
    page: fc.record({
      projectId: fc.uuid(),
      canonicalUrl: fc.webUrl(),
    }),
    author: fc.record({ name: fc.string({ minLength: 1, maxLength: 40 }) }),
    deletion: fc.option(fc.record({ deletedAt: date, deletedById: fc.uuid() }), { nil: null }),
  })
  .map(({ status, resolvedAt, deletion, ...rest }) => ({
    ...rest,
    status: toDbStatus(status),
    // The resolved timestamp is set exactly when the Status is Resolved.
    resolvedAt: status === STATUSES[2] ? resolvedAt : null,
    deletedAt: deletion?.deletedAt ?? null,
    deletedById: deletion?.deletedById ?? null,
  }));

/** A Content_Edit based on the row's current Content_Version. */
export function matchingContentEditArb(row: { contentVersion: number }): fc.Arbitrary<ContentEdit> {
  return fc.record({
    title: titleArb,
    body: bodyArb,
    category: categoryArb,
    expectedVersion: fc.constant(row.contentVersion),
  });
}
