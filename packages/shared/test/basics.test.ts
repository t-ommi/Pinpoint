import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  CATEGORIES,
  CategorySchema,
  collapseWhitespace,
  EmailSchema,
  normalizeEmail,
  ROLES,
  STATUSES,
  StatusSchema,
  trimmedLength,
} from "../src/index";

describe("enums", () => {
  it("lists the exact values", () => {
    expect(ROLES).toEqual(["Owner", "Member", "Reviewer"]);
    expect(STATUSES).toEqual(["Open", "In progress", "Resolved"]);
    expect(CATEGORIES).toEqual([
      "Bug",
      "Design",
      "Suggestion",
      "Accessibility",
      "Content",
      "Other",
    ]);
    expect(StatusSchema.safeParse("Closed").success).toBe(false);
    expect(CategorySchema.safeParse("Bug").success).toBe(true);
  });
});

describe("text", () => {
  it("collapses whitespace runs", () => {
    expect(collapseWhitespace("a \n\t b  c")).toBe("a b c");
    expect(trimmedLength("  ab  ")).toBe(2);
  });
  it("never leaves consecutive whitespace", () => {
    fc.assert(
      fc.property(fc.string(), (s) => {
        expect(/\s\s/.test(collapseWhitespace(s))).toBe(false);
      }),
    );
  });
});

describe("email", () => {
  it("normalizes", () => {
    expect(normalizeEmail("  A@B.Com ")).toBe("a@b.com");
    expect(EmailSchema.parse(" X@Y.z ")).toBe("x@y.z");
  });
  it("rejects malformed addresses", () => {
    for (const bad of ["", "a", "@b", "a@", "a@b@c", `${"a".repeat(250)}@b.co`]) {
      expect(EmailSchema.safeParse(bad).success).toBe(false);
    }
    expect(EmailSchema.safeParse(`${"a".repeat(249)}@b.co`).success).toBe(true);
  });
});
