// Feature: feedback-improvements, Property 16: Content_Edit preserves non-content fields
//
// For any Feedback row and any valid Content_Edit with a matching `expectedVersion`,
// `applyContentEdit` returns a row whose Status, resolved timestamp, Priority, Anchor,
// Environment_Snapshot, Page, author, creation timestamp, `pinNumber` and deletion fields equal
// the original.
//
// **Validates: Requirements 9.16**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { feedbackRowArb, matchingContentEditArb } from "../__arbitraries__/feedback";
import { toDbCategory } from "../enum-map";
import { applyContentEdit } from "./feedback";

const now = new Date("2027-06-01T12:00:00Z");

const rowAndEdit = feedbackRowArb.chain((row) =>
  matchingContentEditArb(row).map((edit) => ({ row, edit })),
);

describe("Property 16: Content_Edit preserves non-content fields", () => {
  it("applyContentEdit keeps every non-content field of the row", () => {
    fc.assert(
      fc.property(rowAndEdit, ({ row, edit }) => {
        const original = structuredClone(row);
        const result = applyContentEdit(row, edit, now);

        const unchanged =
          edit.title === row.title &&
          edit.body === row.body &&
          toDbCategory(edit.category) === row.category;
        if (unchanged) {
          expect(result.kind).toBe("noop");
          return;
        }
        expect(result.kind).toBe("update");
        if (result.kind !== "update") return;

        const {
          title: _t,
          body: _b,
          category: _c,
          contentVersion: _v,
          editedAt: _e,
          ...preserved
        } = result.row;
        const {
          title: _ot,
          body: _ob,
          category: _oc,
          contentVersion: _ov,
          editedAt: _oe,
          ...originalPreserved
        } = original;
        expect(preserved).toEqual(originalPreserved);

        // The fields named by Req 9.16, checked one by one.
        expect(result.row.status).toBe(original.status);
        expect(result.row.resolvedAt).toEqual(original.resolvedAt);
        expect(result.row.priority).toBe(original.priority);
        expect(result.row.anchor).toEqual(original.anchor);
        expect(result.row.environment).toEqual(original.environment);
        expect(result.row.pageId).toBe(original.pageId);
        expect(result.row.page).toEqual(original.page);
        expect(result.row.authorId).toBe(original.authorId);
        expect(result.row.author).toEqual(original.author);
        expect(result.row.createdAt).toEqual(original.createdAt);
        expect(result.row.pinNumber).toBe(original.pinNumber);
        expect(result.row.deletedAt).toEqual(original.deletedAt);
        expect(result.row.deletedById).toBe(original.deletedById);

        // The input row is not mutated.
        expect(row).toEqual(original);
      }),
      { numRuns: 200 },
    );
  });
});
