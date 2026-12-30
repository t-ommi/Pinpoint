// Feature: feedback-improvements, Property 10: Item permission rules match the reference table
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { can, canOnItem, ITEM_RULES, ROLES, type ItemOperation, type Role } from "../src/index";

/**
 * Reference table written out from Requirement 16.1 (with 6.1, 6.2, 9.9, 10.7,
 * 12.5, 13.4, 14.4, 15.2). Each entry answers "may a User with this Role, who is
 * or is not the Item_Author, perform the operation?".
 */
const REFERENCE: Record<ItemOperation, (role: Role, isAuthor: boolean) => boolean> = {
  // 6.1, 6.2: Owner, Member or Item_Author may change Priority; a non-author Reviewer may not.
  "feedback.priority": (role, isAuthor) => role === "Owner" || role === "Member" || isAuthor,
  // 9.9, 10.7: Content_Edit by Item_Author only, including when the User is an Owner.
  "feedback.edit": (_role, isAuthor) => isAuthor,
  "reply.edit": (_role, isAuthor) => isAuthor,
  // 13.4, 14.4: delete by Item_Author or Owner.
  "feedback.delete": (role, isAuthor) => role === "Owner" || isAuthor,
  "reply.delete": (role, isAuthor) => role === "Owner" || isAuthor,
  // 12.5: Revision_History view by Item_Author or Owner.
  "feedback.history": (role, isAuthor) => role === "Owner" || isAuthor,
  "reply.history": (role, isAuthor) => role === "Owner" || isAuthor,
};

const roleArb = fc.constantFrom<Role>(...ROLES);
const opArb = fc.constantFrom<ItemOperation>(...(Object.keys(REFERENCE) as ItemOperation[]));

describe("Property 10: Item permission rules match the reference table", () => {
  /** **Validates: Requirements 6.1, 6.2, 9.9, 10.7, 12.5, 13.4, 14.4, 15.2, 16.1** */
  it("canOnItem agrees with the reference table for every Role, author relation and item operation", () => {
    fc.assert(
      fc.property(roleArb, opArb, fc.boolean(), (role, op, isAuthor) => {
        expect(canOnItem(role, op, isAuthor)).toBe(REFERENCE[op](role, isAuthor));
      }),
      { numRuns: 200 },
    );
  });

  /** **Validates: Requirements 15.2, 16.1** */
  it("only Owners may view Deleted_Items", () => {
    fc.assert(
      fc.property(roleArb, (role) => {
        expect(can(role, "deleted.view")).toBe(role === "Owner");
      }),
      { numRuns: 100 },
    );
  });

  /** **Validates: Requirements 16.1** */
  it("ITEM_RULES defines exactly the operations of the reference table", () => {
    expect(Object.keys(ITEM_RULES).sort()).toEqual(Object.keys(REFERENCE).sort());
  });
});
