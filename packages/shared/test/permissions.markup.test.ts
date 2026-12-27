// Who may change the Markup of a Feedback item (annotation-tools Req 17.1, 17.9).
import { describe, expect, it } from "vitest";
import { canEditMarkup, PERMISSIONS, type Role } from "../src/index";

describe("canEditMarkup", () => {
  const cases: [Role, boolean, boolean][] = [
    ["Owner", true, true],
    ["Owner", false, true],
    ["Member", true, true],
    ["Member", false, true],
    ["Reviewer", true, true],
    ["Reviewer", false, false],
  ];
  it.each(cases)("role %s, author %s -> %s", (role, isAuthor, expected) => {
    expect(canEditMarkup(role, isAuthor)).toBe(expected);
  });

  it("leaves the route minimum for reattachment at Reviewer", () => {
    expect(PERMISSIONS["feedback.reattach"]).toBe("Reviewer");
  });
});
