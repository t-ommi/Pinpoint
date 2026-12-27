// Feature: feedback-improvements, Property 8: Mismatch detection is exact
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  environmentMismatches,
  type CurrentEnvironment,
  type EnvironmentSnapshot,
  type Mismatch,
  type MismatchField,
} from "../src/index";
import { boundedTextArb } from "./arbitraries/anchor";
import { environmentArb } from "./arbitraries/environment";

/** Dotted version strings such as "126.0.6478.61", plus free text that may contain dots. */
const versionArb: fc.Arbitrary<string> = fc.oneof(
  fc
    .array(fc.integer({ min: 0, max: 9999 }), { minLength: 1, maxLength: 4 })
    .map((parts) => parts.join(".")),
  boundedTextArb(1, 64),
);

/** A version with the same major part as `version` and an arbitrary remainder. */
const sameMajorArb = (version: string): fc.Arbitrary<string> =>
  fc
    .array(fc.integer({ min: 0, max: 9999 }), { maxLength: 3 })
    .map((rest) => [version.split(".")[0], ...rest].join("."));

/**
 * Builds a current value from the captured one: often equal (or equivalent), sometimes null,
 * sometimes independent. This keeps both the "differ" and "no difference" cases common.
 */
const currentFrom = <T>(
  captured: T | null,
  equivalent: (value: T) => fc.Arbitrary<T>,
  other: fc.Arbitrary<T>,
): fc.Arbitrary<T | null> =>
  captured === null
    ? fc.option(other)
    : fc.oneof(equivalent(captured), fc.constant(null), other);

const currentArb = (captured: EnvironmentSnapshot): fc.Arbitrary<CurrentEnvironment> =>
  fc.record({
    browserName: currentFrom(captured.browserName, fc.constant, boundedTextArb(1, 64)),
    browserVersion: currentFrom(captured.browserVersion, sameMajorArb, versionArb),
    osName: currentFrom(captured.osName, fc.constant, boundedTextArb(1, 64)),
    devicePixelRatio: currentFrom(
      captured.devicePixelRatio,
      // Unrounded browser values that round to the captured 2-decimal value.
      (ratio) => fc.double({ min: -0.004, max: 0.004, noNaN: true }).map((d) => ratio + d),
      fc.double({ min: 0.01, max: 16, noNaN: true }),
    ),
    colorScheme: currentFrom(
      captured.colorScheme,
      fc.constant,
      fc.constantFrom("light" as const, "dark" as const),
    ),
  });

const casesArb = environmentArb.chain((captured) =>
  currentArb(captured).map((current) => ({ captured, current })),
);

const major = (version: string | null): string | null =>
  version === null ? null : (version.split(".")[0] as string);

const round2 = (ratio: number | null): number | null =>
  ratio === null ? null : Math.round(ratio * 100) / 100;

/** Reference model of Req 4.10: compared fields, in order, that are both non-null and differ. */
function expectedMismatches(
  captured: EnvironmentSnapshot,
  current: CurrentEnvironment,
): Mismatch[] {
  const compared: [MismatchField, string | number | null, string | number | null][] = [
    ["browserName", captured.browserName, current.browserName],
    ["browserMajorVersion", major(captured.browserVersion), major(current.browserVersion)],
    ["osName", captured.osName, current.osName],
    ["devicePixelRatio", captured.devicePixelRatio, round2(current.devicePixelRatio)],
    ["colorScheme", captured.colorScheme, current.colorScheme],
  ];
  return compared
    .filter(([, a, b]) => a !== null && b !== null && a !== b)
    .map(([field, a, b]) => ({ field, captured: String(a), current: String(b) }));
}

describe("Property 8: Mismatch detection is exact", () => {
  /** **Validates: Requirements 4.10, 4.11** */
  it("returns exactly the compared fields that are both non-null and differ, with both values", () => {
    fc.assert(
      fc.property(casesArb, ({ captured, current }) => {
        const result = environmentMismatches(captured, current);
        expect(result).toEqual(expectedMismatches(captured, current));
        const fields = result.map((m) => m.field);
        expect(new Set(fields).size).toBe(fields.length);
        for (const m of result) expect(m.captured).not.toBe(m.current);
      }),
      { numRuns: 300 },
    );
  });

  /** **Validates: Requirements 4.11** */
  it("returns an empty list when every compared value is equal, equivalent or null", () => {
    const matchingArb = environmentArb.chain((captured) =>
      fc
        .record({
          browserName: fc.option(fc.constant(captured.browserName)).map((v) => v ?? null),
          browserVersion:
            captured.browserVersion === null
              ? fc.option(versionArb)
              : fc.option(sameMajorArb(captured.browserVersion)),
          osName: fc.option(fc.constant(captured.osName)).map((v) => v ?? null),
          devicePixelRatio:
            captured.devicePixelRatio === null
              ? fc.option(fc.double({ min: 0.01, max: 16, noNaN: true }))
              : fc.option(
                  fc
                    .double({ min: -0.004, max: 0.004, noNaN: true })
                    .map((d) => (captured.devicePixelRatio as number) + d),
                ),
          colorScheme:
            captured.colorScheme === null
              ? fc.option(fc.constantFrom("light" as const, "dark" as const))
              : fc.option(fc.constant(captured.colorScheme)),
        })
        .map((current: CurrentEnvironment) => ({ captured, current })),
    );
    fc.assert(
      fc.property(matchingArb, ({ captured, current }) => {
        expect(environmentMismatches(captured, current)).toEqual([]);
      }),
      { numRuns: 200 },
    );
  });
});
