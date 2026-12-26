import { describe, expect, it } from "vitest";
import { checkTestDatabaseUrl, databaseIdentity, redact } from "./test-db";

const DEV = "postgresql://dev:secret@ep-dev-1.eu.example.test:5432/app?sslmode=require";
const DEV_POOLED =
  "postgresql://dev:secret@ep-dev-1-pooler.eu.example.test:5432/app?sslmode=require";
const TEST = "postgresql://dev:secret@ep-test-2.eu.example.test:5432/app?sslmode=require";

describe("databaseIdentity", () => {
  it("compares host and database name, ignoring credentials, port, query and the pooler suffix", () => {
    expect(databaseIdentity(DEV)).toBe("ep-dev-1.eu.example.test/app");
    expect(databaseIdentity(DEV_POOLED)).toBe(databaseIdentity(DEV));
    expect(databaseIdentity("postgres://u:p@EP-DEV-1.eu.example.test/app")).toBe(
      databaseIdentity(DEV),
    );
  });

  it("rejects values that are not postgres URLs", () => {
    expect(databaseIdentity("not a url")).toBeNull();
    expect(databaseIdentity("mysql://u:p@host/db")).toBeNull();
  });
});

describe("checkTestDatabaseUrl", () => {
  it("accepts a test database that differs from both dev URLs", () => {
    expect(
      checkTestDatabaseUrl({ TEST_DATABASE_URL: TEST, DATABASE_URL: DEV_POOLED, DIRECT_URL: DEV }),
    ).toEqual({
      ok: true,
      url: TEST,
    });
  });

  it("refuses when TEST_DATABASE_URL is unset or blank", () => {
    expect(checkTestDatabaseUrl({ DIRECT_URL: DEV }).ok).toBe(false);
    expect(checkTestDatabaseUrl({ TEST_DATABASE_URL: "  ", DIRECT_URL: DEV }).ok).toBe(false);
  });

  it("refuses when TEST_DATABASE_URL matches DATABASE_URL or DIRECT_URL", () => {
    const viaPooler = checkTestDatabaseUrl({ TEST_DATABASE_URL: DEV, DATABASE_URL: DEV_POOLED });
    const viaDirect = checkTestDatabaseUrl({ TEST_DATABASE_URL: DEV_POOLED, DIRECT_URL: DEV });
    expect(viaPooler).toMatchObject({ ok: false, reason: expect.stringContaining("DATABASE_URL") });
    expect(viaDirect).toMatchObject({ ok: false, reason: expect.stringContaining("DIRECT_URL") });
  });

  it("refuses when a dev URL cannot be parsed, and never puts a URL in the reason", () => {
    const result = checkTestDatabaseUrl({ TEST_DATABASE_URL: TEST, DIRECT_URL: "garbage" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).not.toContain("secret");
  });
});

describe("redact", () => {
  it("removes the full URL, its password and its host from text", () => {
    const text = `failed ${TEST} at ep-test-2.eu.example.test with secret`;
    const out = redact(text, [TEST]);
    expect(out).not.toContain("ep-test-2");
    expect(out).not.toContain("secret");
  });
});
