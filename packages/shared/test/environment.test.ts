import { describe, expect, it } from "vitest";
import * as fc from "fast-check";
import {
  EnvironmentSchema,
  environmentMismatches,
  environmentRows,
  environmentText,
  parseEnvironmentValue,
  type EnvironmentSnapshot,
} from "../src/index";
import { environmentArb, invalidEnvironmentArb } from "./arbitraries/environment";

const snapshot: EnvironmentSnapshot = {
  version: 1,
  browserName: "Chrome",
  browserVersion: "126.0.6478.61",
  osName: "Windows",
  osVersion: "10.0",
  userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0",
  viewportWidth: 1280,
  viewportHeight: 800,
  screenWidth: 1920,
  screenHeight: 1080,
  devicePixelRatio: 1.5,
  scrollX: 0,
  scrollY: 640,
  language: "en-US",
  timeZone: "Europe/London",
  colorScheme: "dark",
  touchSupport: false,
};

describe("EnvironmentSchema", () => {
  it("accepts a full snapshot and an all-null snapshot", () => {
    expect(EnvironmentSchema.parse(snapshot)).toEqual(snapshot);
    const nulls = Object.fromEntries(
      Object.keys(snapshot).map((k) => [k, k === "version" ? 1 : null]),
    );
    expect(EnvironmentSchema.safeParse(nulls).success).toBe(true);
  });

  it("enforces bounds", () => {
    expect(EnvironmentSchema.safeParse({ ...snapshot, devicePixelRatio: 0 }).success).toBe(false);
    expect(EnvironmentSchema.safeParse({ ...snapshot, devicePixelRatio: 16 }).success).toBe(true);
    expect(EnvironmentSchema.safeParse({ ...snapshot, viewportWidth: 0 }).success).toBe(false);
    expect(EnvironmentSchema.safeParse({ ...snapshot, scrollY: 10_000_001 }).success).toBe(false);
    expect(EnvironmentSchema.safeParse({ ...snapshot, language: "x".repeat(36) }).success).toBe(
      false,
    );
    expect(EnvironmentSchema.safeParse({ ...snapshot, extra: 1 }).success).toBe(false);
  });

  it("arbitraries produce accepted and single-field-rejected snapshots", () => {
    fc.assert(
      fc.property(environmentArb, (env) => EnvironmentSchema.safeParse(env).success),
      { numRuns: 100 },
    );
    fc.assert(
      fc.property(invalidEnvironmentArb, ({ value, field }) => {
        const result = EnvironmentSchema.safeParse(value);
        expect(result.success).toBe(false);
        const paths = result.error!.issues.flatMap((i) =>
          i.code === "unrecognized_keys" ? i.keys : [i.path[0]],
        );
        expect(paths).toContain(field);
      }),
      { numRuns: 100 },
    );
  });
});

describe("parseEnvironmentValue", () => {
  it("returns null for invalid values", () => {
    expect(parseEnvironmentValue(null)).toBeNull();
    expect(parseEnvironmentValue({ ...snapshot, version: 2 })).toBeNull();
    expect(parseEnvironmentValue(snapshot)).toEqual(snapshot);
  });
});

describe("environmentRows and environmentText", () => {
  it("shows Unknown for null values", () => {
    const rows = environmentRows({ ...snapshot, osVersion: null, touchSupport: null });
    expect(rows.find((r) => r.label === "Operating system version")?.value).toBe("Unknown");
    expect(rows.find((r) => r.label === "Touch support")?.value).toBe("Unknown");
    expect(rows.find((r) => r.label === "Browser")?.value).toBe("Chrome");
  });

  it("includes the user agent and the canonical URL", () => {
    const text = environmentText(snapshot, "https://example.com/a", { width: 1, height: 1 });
    expect(text).toContain(snapshot.userAgent);
    expect(text).toContain("https://example.com/a");
    expect(text).toContain("Device pixel ratio: 1.5");
  });

  it("describes a missing snapshot with the captured viewport", () => {
    const text = environmentText(null, "https://example.com/", { width: 390, height: 844 });
    expect(text).toContain("Environment not captured");
    expect(text).toContain("390 × 844");
    expect(text).toContain("https://example.com/");
  });
});

describe("environmentMismatches", () => {
  const current = {
    browserName: "Chrome",
    browserVersion: "126.1",
    osName: "Windows",
    devicePixelRatio: 1.5,
    colorScheme: "dark" as const,
  };

  it("returns no mismatches for matching values and the same major version", () => {
    expect(environmentMismatches(snapshot, current)).toEqual([]);
  });

  it("lists differing fields with both values", () => {
    expect(
      environmentMismatches(snapshot, {
        ...current,
        browserName: "Firefox",
        browserVersion: "127.0",
        devicePixelRatio: 2,
        colorScheme: "light",
      }),
    ).toEqual([
      { field: "browserName", captured: "Chrome", current: "Firefox" },
      { field: "browserMajorVersion", captured: "126", current: "127" },
      { field: "devicePixelRatio", captured: "1.5", current: "2" },
      { field: "colorScheme", captured: "dark", current: "light" },
    ]);
  });

  it("skips fields that are null on either side", () => {
    expect(
      environmentMismatches(
        { ...snapshot, osName: null },
        { ...current, osName: "macOS", colorScheme: null },
      ),
    ).toEqual([]);
  });
});
