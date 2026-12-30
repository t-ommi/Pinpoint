import { describe, expect, it } from "vitest";
import {
  ROLES,
  SELECTABLE_PRIORITIES,
  normalizePageUrl,
  parseAnchorValue,
  printAnchor,
} from "@pinpoint/shared";
import { toDbPriority } from "../apps/web/src/server/enum-map";
import { SEED_FEEDBACK_IDS, SEED_PROJECT_ID, SEED_USERS, buildSeedData } from "./seed-data";

const NOW = new Date("2026-12-26T12:00:00.000Z");

describe("buildSeedData", () => {
  it("has one User per Role with unique normalized emails", () => {
    const data = buildSeedData("http://localhost:5173", NOW);
    expect(data.users.map((u) => u.role)).toEqual([...ROLES]);
    const emails = data.users.map((u) => u.email);
    expect(new Set(emails).size).toBe(3);
    for (const email of emails) expect(email).toMatch(/^[a-z]+@example\.test$/);
  });

  it("uses the canonical DEMO_URL as Project Base_URL and Page URL", () => {
    const data = buildSeedData("HTTP://LocalHost:5173/?utm_source=x#top", NOW);
    expect(data.project.id).toBe(SEED_PROJECT_ID);
    expect(data.project.baseUrl).toBe("http://localhost:5173/");
    expect(data.page.canonicalUrl).toBe(data.project.baseUrl);
    const again = normalizePageUrl(data.page.canonicalUrl);
    expect(again.ok && again.value).toBe(data.page.canonicalUrl);
  });

  it("gives each seeded User a Membership with the User's Role", () => {
    const data = buildSeedData("https://demo.example.test", NOW);
    expect(data.memberships).toEqual([
      { userKey: "owner", role: "OWNER" },
      { userKey: "member", role: "MEMBER" },
      { userKey: "reviewer", role: "REVIEWER" },
    ]);
    expect(data.project.ownerKey).toBe("owner");
  });

  it("has 3 Feedback items with fixed ids, valid Anchors and at least 2 Statuses", () => {
    const data = buildSeedData("http://localhost:5173", NOW);
    expect(data.feedback.map((f) => f.id)).toEqual([...SEED_FEEDBACK_IDS]);
    expect(new Set(data.feedback.map((f) => f.status)).size).toBeGreaterThanOrEqual(2);
    for (const item of data.feedback) {
      const parsed = parseAnchorValue(item.anchor);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) expect(JSON.stringify(item.anchor)).toBe(printAnchor(parsed.value));
      expect(SEED_USERS.some((u) => u.key === item.authorKey)).toBe(true);
    }
  });

  it("gives every Feedback item a Selectable_Priority", () => {
    const data = buildSeedData("http://localhost:5173", NOW);
    for (const item of data.feedback) {
      expect(SELECTABLE_PRIORITIES.map(toDbPriority)).toContain(item.priority);
    }
  });

  it("sets resolvedAt exactly when the status is Resolved", () => {
    const data = buildSeedData("http://localhost:5173", NOW);
    for (const item of data.feedback) {
      expect(item.resolvedAt !== null).toBe(item.status === "RESOLVED");
      if (item.resolvedAt) expect(item.resolvedAt).toEqual(NOW);
    }
  });

  it("returns identical data on repeated calls", () => {
    expect(buildSeedData("http://localhost:5173", NOW)).toEqual(
      buildSeedData("http://localhost:5173", NOW),
    );
  });

  it("rejects a DEMO_URL that is not an absolute http(s) URL", () => {
    expect(() => buildSeedData("", NOW)).toThrow(/DEMO_URL/);
    expect(() => buildSeedData("ftp://demo.example.test", NOW)).toThrow(/unsupported_scheme/);
  });
});
