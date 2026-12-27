// Unit tests for env.ts (Req 1.8, 2.1, 2.7, 2.8). The property test is task 4.3.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ENV_KEYS, loadEnv, parseEnv, type EnvIo } from "./env";

const VALID = {
  APP_URL: "https://app.example.test",
  DATABASE_URL: "postgresql://u:pooled-secret@db.example.test:5432/app",
  DIRECT_URL: "postgresql://u:direct-secret@db.example.test:5432/app",
  AUTH_SECRET: "auth-secret-value-123",
};

function recordingIo(): EnvIo & { logs: string[]; exits: number[] } {
  const logs: string[] = [];
  const exits: number[] = [];
  return { logs, exits, log: (m) => logs.push(m), exit: (c) => exits.push(c) };
}

describe("loadEnv", () => {
  it("returns the validated values and neither logs nor exits", () => {
    const io = recordingIo();
    const result = loadEnv({ ...VALID, UNRELATED: "x" }, io);
    expect(result).toEqual({ ok: true, value: VALID });
    expect(io.logs).toEqual([]);
    expect(io.exits).toEqual([]);
  });

  it("names every missing or empty variable, logs no values and exits with 1", () => {
    const io = recordingIo();
    const result = loadEnv({ ...VALID, DATABASE_URL: "", AUTH_SECRET: undefined }, io);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.names).toEqual(["DATABASE_URL", "AUTH_SECRET"]);
    expect(io.logs).toEqual([
      "Missing or invalid environment variables: DATABASE_URL, AUTH_SECRET",
    ]);
    expect(io.exits).toEqual([1]);
    for (const value of Object.values(VALID)) expect(io.logs.join("\n")).not.toContain(value);
  });

  it("treats a blank value as missing", () => {
    const result = parseEnv({ ...VALID, DIRECT_URL: "   " });
    expect(result.ok ? [] : result.error.names).toEqual(["DIRECT_URL"]);
  });

  it.each(["ftp://app.example.test", "app.example.test", "/relative", "javascript:alert(1)"])(
    "rejects APP_URL %s without logging it",
    (appUrl) => {
      const io = recordingIo();
      const result = loadEnv({ ...VALID, APP_URL: appUrl }, io);
      expect(result.ok ? [] : result.error.names).toEqual(["APP_URL"]);
      expect(io.logs.join("\n")).not.toContain(appUrl);
      expect(io.exits).toEqual([1]);
    },
  );

  it("uses DATABASE_URL_UNPOOLED as DIRECT_URL when DIRECT_URL is missing or blank", () => {
    const unpooled = "postgresql://u:unpooled-secret@preview.example.test:5432/app";
    for (const direct of [undefined, "", "  "]) {
      const result = parseEnv({ ...VALID, DIRECT_URL: direct, DATABASE_URL_UNPOOLED: unpooled });
      expect(result).toEqual({ ok: true, value: { ...VALID, DIRECT_URL: unpooled } });
    }
  });

  it("prefers an explicit DIRECT_URL over DATABASE_URL_UNPOOLED", () => {
    const result = parseEnv({
      ...VALID,
      DATABASE_URL_UNPOOLED: "postgresql://u:other@preview.example.test:5432/app",
    });
    expect(result).toEqual({ ok: true, value: VALID });
  });

  it("still names DIRECT_URL when neither it nor DATABASE_URL_UNPOOLED is set", () => {
    const result = parseEnv({ ...VALID, DIRECT_URL: undefined, DATABASE_URL_UNPOOLED: " " });
    expect(result.ok ? [] : result.error.names).toEqual(["DIRECT_URL"]);
  });

  it("uses the branch address as APP_URL on a Vercel preview when APP_URL is missing or blank", () => {
    for (const app of [undefined, "", " "]) {
      const result = parseEnv({
        ...VALID,
        APP_URL: app,
        VERCEL_ENV: "preview",
        VERCEL_BRANCH_URL: "pinpoint-git-feature-team.vercel.app",
      });
      expect(result).toEqual({
        ok: true,
        value: { ...VALID, APP_URL: "https://pinpoint-git-feature-team.vercel.app" },
      });
    }
  });

  it("keeps an explicit APP_URL on a preview, and never falls back outside a preview", () => {
    const branch = { VERCEL_BRANCH_URL: "pinpoint-git-feature-team.vercel.app" };
    expect(parseEnv({ ...VALID, ...branch, VERCEL_ENV: "preview" })).toEqual({
      ok: true,
      value: VALID,
    });
    for (const vercelEnv of ["production", "development", undefined]) {
      const result = parseEnv({ ...VALID, ...branch, APP_URL: undefined, VERCEL_ENV: vercelEnv });
      expect(result.ok ? [] : result.error.names).toEqual(["APP_URL"]);
    }
  });

  it("still names APP_URL on a preview without a branch address", () => {
    const result = parseEnv({ ...VALID, APP_URL: undefined, VERCEL_ENV: "preview" });
    expect(result.ok ? [] : result.error.names).toEqual(["APP_URL"]);
  });

  it("names all four variables when the environment is empty", () => {
    const result = parseEnv({});
    expect(result.ok ? [] : result.error.names).toEqual([...ENV_KEYS]);
  });
});

describe(".env.example", () => {
  const examplePath = fileURLToPath(new URL("../../../../.env.example", import.meta.url));
  const example = Object.fromEntries(
    readFileSync(examplePath, "utf8")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("#") && line.includes("="))
      .map((line) => [line.slice(0, line.indexOf("=")).trim(), line.slice(line.indexOf("=") + 1)]),
  );

  it("lists every key read by env.ts (Req 1.8)", () => {
    const missing = ENV_KEYS.filter((key) => !(key in example));
    expect(missing).toEqual([]);
  });

  it("has placeholder values that pass validation", () => {
    expect(parseEnv(example).ok).toBe(true);
  });
});
