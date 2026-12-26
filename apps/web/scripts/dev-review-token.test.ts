// Unit tests for the pure parts of the development Review_Token script.
import { describe, expect, it } from "vitest";
import { SEED_PROJECT_ID } from "../../../prisma/seed-data";
import { DEFAULT_DEV_EMAIL, assertDevelopment, parseDevTokenArgs } from "./dev-review-token";

describe("dev-review-token", () => {
  it("refuses to run when NODE_ENV is production", () => {
    expect(() => assertDevelopment("production")).toThrow(/development only/);
    expect(() => assertDevelopment("development")).not.toThrow();
    expect(() => assertDevelopment(undefined)).not.toThrow();
  });

  it("defaults to the seeded Owner and Project", () => {
    expect(parseDevTokenArgs([])).toEqual({
      email: DEFAULT_DEV_EMAIL,
      projectId: SEED_PROJECT_ID,
    });
    expect(DEFAULT_DEV_EMAIL).toBe("owner@example.test");
  });

  it("parses and normalizes the flags", () => {
    const projectId = "22222222-2222-4222-8222-222222222222";
    expect(
      parseDevTokenArgs(["--", "--email", " Member@Example.TEST ", "--project", projectId]),
    ).toEqual({ email: "member@example.test", projectId });
  });

  it("rejects unknown flags and a non-UUID project", () => {
    expect(() => parseDevTokenArgs(["--secret"])).toThrow(/Unknown/);
    expect(() => parseDevTokenArgs(["--email"])).toThrow(/incomplete/);
    expect(() => parseDevTokenArgs(["--project", "nope"])).toThrow(/UUID/);
  });
});
