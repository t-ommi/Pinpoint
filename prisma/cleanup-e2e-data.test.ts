import { describe, expect, it } from "vitest";
import { isE2eUser, planCleanup } from "./cleanup-e2e-data";

const TEST_USER = {
  id: "u-test",
  email: "run-owner-mkx1abc123w0-1@example.com",
  name: "E2E owner mkx1abc123w0-2",
};
const REAL_USER = { id: "u-real", email: "someone@example.org", name: "Tommy" };

describe("isE2eUser", () => {
  it("matches Users created by the Acceptance_Suite fixtures", () => {
    expect(isE2eUser(TEST_USER)).toBe(true);
  });

  it("needs both the email and the name shape", () => {
    expect(isE2eUser({ ...TEST_USER, name: "Tommy" })).toBe(false);
    expect(isE2eUser({ ...TEST_USER, email: "tommy@example.com" })).toBe(false);
    expect(isE2eUser({ ...TEST_USER, email: "run-owner-mkx1abc123w0-1@example.com.evil" })).toBe(
      false,
    );
    expect(isE2eUser(REAL_USER)).toBe(false);
  });
});

describe("planCleanup", () => {
  it("selects test Users and the Projects they own, and leaves real Projects alone", () => {
    const plan = planCleanup({
      users: [TEST_USER, REAL_USER],
      projects: [
        { id: "p-test", ownerId: "u-test" },
        { id: "p-real", ownerId: "u-real" },
      ],
      authoredIn: [{ authorId: "u-test", projectId: "p-test" }],
    });
    expect(plan).toEqual({ userIds: ["u-test"], projectIds: ["p-test"], blockers: 0 });
  });

  it("counts test User Feedback or Replies in real Projects as blockers", () => {
    const plan = planCleanup({
      users: [TEST_USER, REAL_USER],
      projects: [{ id: "p-real", ownerId: "u-real" }],
      authoredIn: [{ authorId: "u-test", projectId: "p-real" }],
    });
    expect(plan.blockers).toBe(1);
  });
});
