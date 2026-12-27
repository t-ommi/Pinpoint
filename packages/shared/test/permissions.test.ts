import { describe, expect, it } from "vitest";
import { can, canOnItem, ITEM_RULES, PERMISSIONS, roleMeets, roleRank } from "../src/index";

describe("permissions", () => {
  it("orders roles Owner > Member > Reviewer", () => {
    expect(roleRank("Owner")).toBeGreaterThan(roleRank("Member"));
    expect(roleRank("Member")).toBeGreaterThan(roleRank("Reviewer"));
    expect(roleMeets("Member", "Member")).toBe(true);
    expect(roleMeets("Reviewer", "Member")).toBe(false);
  });

  it("lets Reviewers view, create, reply, reattach and mint review tokens", () => {
    for (const op of [
      "feedback.view",
      "feedback.create",
      "feedback.reattach",
      "reply.view",
      "reply.create",
      "reviewToken.create",
    ] as const) {
      expect(can("Reviewer", op)).toBe(true);
    }
    expect(can("Reviewer", "feedback.status")).toBe(false);
  });

  it("lets Members change status but not manage the project", () => {
    expect(can("Member", "feedback.status")).toBe(true);
    expect(can("Member", "invite.create")).toBe(false);
    expect(can("Member", "membership.list")).toBe(false);
  });

  it("lets Owners perform every operation", () => {
    for (const op of Object.keys(PERMISSIONS) as (keyof typeof PERMISSIONS)[]) {
      expect(can("Owner", op)).toBe(true);
    }
  });

  it("shows the Deleted_View only to Owners", () => {
    expect(can("Owner", "deleted.view")).toBe(true);
    expect(can("Member", "deleted.view")).toBe(false);
    expect(can("Reviewer", "deleted.view")).toBe(false);
  });
});

describe("canOnItem", () => {
  it("lets Owner, Member or the author change Priority", () => {
    expect(canOnItem("Owner", "feedback.priority", false)).toBe(true);
    expect(canOnItem("Member", "feedback.priority", false)).toBe(true);
    expect(canOnItem("Reviewer", "feedback.priority", false)).toBe(false);
    expect(canOnItem("Reviewer", "feedback.priority", true)).toBe(true);
  });

  it("lets only the author edit, never a non-author Owner", () => {
    for (const op of ["feedback.edit", "reply.edit"] as const) {
      expect(canOnItem("Owner", op, false)).toBe(false);
      expect(canOnItem("Member", op, false)).toBe(false);
      expect(canOnItem("Reviewer", op, true)).toBe(true);
      expect(canOnItem("Owner", op, true)).toBe(true);
    }
  });

  it("lets the author or an Owner delete and view history", () => {
    for (const op of [
      "feedback.delete",
      "reply.delete",
      "feedback.history",
      "reply.history",
    ] as const) {
      expect(canOnItem("Owner", op, false)).toBe(true);
      expect(canOnItem("Member", op, false)).toBe(false);
      expect(canOnItem("Reviewer", op, false)).toBe(false);
      expect(canOnItem("Member", op, true)).toBe(true);
      expect(canOnItem("Reviewer", op, true)).toBe(true);
    }
  });

  it("covers every item operation in ITEM_RULES", () => {
    expect(Object.keys(ITEM_RULES).sort()).toEqual(
      [
        "feedback.delete",
        "feedback.edit",
        "feedback.history",
        "feedback.priority",
        "reply.delete",
        "reply.edit",
        "reply.history",
      ].sort(),
    );
  });
});
