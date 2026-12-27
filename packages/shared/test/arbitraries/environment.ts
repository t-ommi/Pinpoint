// fast-check generators for Environment_Snapshots (Properties 2 to 5 and the mismatch property).
//
// `environmentArb` yields snapshots the Environment_Schema accepts, with values biased towards the
// bounds of Req 2.2 and null for any field. `invalidEnvironmentArb` yields a valid snapshot mutated
// in exactly one field (or extended with one unknown key) and names that field.
import * as fc from "fast-check";
import type { EnvironmentSnapshot } from "../../src/index";
import { boundedTextArb } from "./anchor";

const intInRange = (min: number, max: number): fc.Arbitrary<number> =>
  fc.oneof(fc.constant(min), fc.constant(max), fc.integer({ min, max }));

const pixelSizeArb = intInRange(1, 100_000);
const scrollArb = intInRange(0, 10_000_000);

/** Ratios in (0, 16], rounded to 2 decimal places as the collector stores them. */
const devicePixelRatioArb: fc.Arbitrary<number> = fc.oneof(
  fc.constant(0.01),
  fc.constant(16),
  fc.constantFrom(1, 1.25, 1.5, 2, 3),
  fc.integer({ min: 1, max: 1600 }).map((n) => n / 100),
);

export const environmentArb: fc.Arbitrary<EnvironmentSnapshot> = fc.record({
  version: fc.constant(1 as const),
  browserName: fc.option(boundedTextArb(1, 64)),
  browserVersion: fc.option(boundedTextArb(1, 64)),
  osName: fc.option(boundedTextArb(1, 64)),
  osVersion: fc.option(boundedTextArb(1, 64)),
  userAgent: fc.option(boundedTextArb(1, 512)),
  viewportWidth: fc.option(pixelSizeArb),
  viewportHeight: fc.option(pixelSizeArb),
  screenWidth: fc.option(pixelSizeArb),
  screenHeight: fc.option(pixelSizeArb),
  devicePixelRatio: fc.option(devicePixelRatioArb),
  scrollX: fc.option(scrollArb),
  scrollY: fc.option(scrollArb),
  language: fc.option(boundedTextArb(1, 35)),
  timeZone: fc.option(boundedTextArb(1, 64)),
  colorScheme: fc.option(fc.constantFrom("light" as const, "dark" as const)),
  touchSupport: fc.option(fc.boolean()),
});

/** Values outside every field's type: objects, arrays and undefined (a missing key). */
const wrongTypeArb: fc.Arbitrary<unknown> = fc.constantFrom(undefined, {}, []);

const invalidString = (max: number): fc.Arbitrary<unknown> =>
  fc.oneof(fc.constant(""), boundedTextArb(max + 1, max + 8), fc.constantFrom(1, true, {}));

const invalidInt = (min: number, max: number): fc.Arbitrary<unknown> =>
  fc.oneof(
    fc.constant(min - 1),
    fc.constant(max + 1),
    fc.integer({ min: max + 1, max: max * 10 }),
    fc.constantFrom(min + 0.5, Number.NaN, Number.POSITIVE_INFINITY, "10", false),
  );

/** For each field, values the Environment_Schema rejects. */
const invalidValueArbs: Record<keyof EnvironmentSnapshot, fc.Arbitrary<unknown>> = {
  version: fc.constantFrom(0, 2, "1", null),
  browserName: invalidString(64),
  browserVersion: invalidString(64),
  osName: invalidString(64),
  osVersion: invalidString(64),
  userAgent: invalidString(512),
  viewportWidth: invalidInt(1, 100_000),
  viewportHeight: invalidInt(1, 100_000),
  screenWidth: invalidInt(1, 100_000),
  screenHeight: invalidInt(1, 100_000),
  devicePixelRatio: fc.constantFrom(0, -1, 16.01, 100, Number.NaN, "2", true),
  scrollX: invalidInt(0, 10_000_000),
  scrollY: invalidInt(0, 10_000_000),
  language: invalidString(35),
  timeZone: invalidString(64),
  colorScheme: fc.constantFrom("", "Light", "auto", 1, true),
  touchSupport: fc.constantFrom("true", 1, 0, "yes"),
};

const FIELDS = Object.keys(invalidValueArbs) as (keyof EnvironmentSnapshot)[];

/** Unknown key names that are not Environment_Schema fields. */
const unknownKeyArb: fc.Arbitrary<string> = fc
  .string({ minLength: 1, maxLength: 16 })
  .filter((key) => !(FIELDS as string[]).includes(key) && key !== "__proto__");

export type InvalidEnvironment = {
  /** The mutated snapshot. */
  value: Record<string, unknown>;
  /** The field or unknown key the schema should name in its issue path. */
  field: string;
};

/** A valid snapshot with exactly one field made invalid, or one unknown key added. */
export const invalidEnvironmentArb: fc.Arbitrary<InvalidEnvironment> = fc.oneof(
  fc.tuple(environmentArb, fc.constantFrom(...FIELDS)).chain(([snapshot, field]) =>
    fc.oneof(invalidValueArbs[field], wrongTypeArb).map((bad): InvalidEnvironment => {
      const value: Record<string, unknown> = { ...snapshot };
      if (bad === undefined) delete value[field];
      else value[field] = bad;
      return { value, field };
    }),
  ),
  fc
    .tuple(environmentArb, unknownKeyArb, fc.jsonValue())
    .map(([snapshot, key, extra]): InvalidEnvironment => ({
      value: { ...snapshot, [key]: extra },
      field: key,
    })),
);
