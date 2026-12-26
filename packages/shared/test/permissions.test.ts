import { describe, expect, it } from "vitest";
import { can, PERMISSIONS, roleMeets, roleRank } from "../src/index";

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
});
