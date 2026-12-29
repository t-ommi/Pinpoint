// Feature: feedback-improvements, Property 1: Collected environment is always valid and rounded
// Validates: Requirements 1.1, 1.2, 1.3, 1.7
import { EnvironmentSchema } from "@pinpoint/shared";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { collectEnvironment } from "../src/environment-collector";

type Read = { kind: "absent" } | { kind: "throws" } | { kind: "value"; value: number };

const numberValue = fc.oneof(
  fc.double({ noDefaultInfinity: false, noNaN: false }),
  fc.double({ min: -1000, max: 5000 }),
  fc.integer(),
  fc.constantFrom(Number.NaN, Infinity, -Infinity, -0, 0, 1e300, -1e300, 0.5, 1.5, -0.4),
);

const readArb: fc.Arbitrary<Read> = fc.oneof(
  fc.constant<Read>({ kind: "absent" }),
  fc.constant<Read>({ kind: "throws" }),
  numberValue.map<Read>((value) => ({ kind: "value", value })),
);

type StringRead = { kind: "absent" } | { kind: "throws" } | { kind: "value"; value: string };
const stringReadArb: fc.Arbitrary<StringRead> = fc.oneof(
  fc.constant<StringRead>({ kind: "absent" }),
  fc.constant<StringRead>({ kind: "throws" }),
  fc.string({ maxLength: 700 }).map<StringRead>((value) => ({ kind: "value", value })),
);

/** Defines `key` on `target` as absent, a throwing getter, or the given value. */
function define(target: object, key: string, read: Read | StringRead): void {
  if (read.kind === "absent") return;
  Object.defineProperty(target, key, {
    enumerable: true,
    get() {
      if (read.kind === "throws") throw new Error("blocked");
      return read.value;
    },
  });
}

const stateArb = fc.record({
  innerWidth: readArb,
  innerHeight: readArb,
  scrollX: readArb,
  scrollY: readArb,
  devicePixelRatio: readArb,
  screenWidth: readArb,
  screenHeight: readArb,
  screenPresent: fc.boolean(),
  userAgent: stringReadArb,
  language: stringReadArb,
  maxTouchPoints: readArb,
  media: fc.constantFrom("absent", "throws", "dark", "light"),
});

type State = typeof stateArb extends fc.Arbitrary<infer T> ? T : never;

function buildWindow(state: State): Window {
  const win = {};
  define(win, "innerWidth", state.innerWidth);
  define(win, "innerHeight", state.innerHeight);
  define(win, "scrollX", state.scrollX);
  define(win, "scrollY", state.scrollY);
  define(win, "devicePixelRatio", state.devicePixelRatio);
  if (state.screenPresent) {
    const screen = {};
    define(screen, "width", state.screenWidth);
    define(screen, "height", state.screenHeight);
    Object.defineProperty(win, "screen", { value: screen, enumerable: true });
  }
  const navigator = {};
  define(navigator, "userAgent", state.userAgent);
  define(navigator, "language", state.language);
  define(navigator, "maxTouchPoints", state.maxTouchPoints);
  Object.defineProperty(win, "navigator", { value: navigator, enumerable: true });
  if (state.media === "throws") {
    Object.defineProperty(win, "matchMedia", {
      value: () => {
        throw new Error("no media");
      },
    });
  } else if (state.media !== "absent") {
    Object.defineProperty(win, "matchMedia", {
      value: () => ({ matches: state.media === "dark" }),
    });
  }
  return win as unknown as Window;
}

/** The input rounded to a whole number, with -0 normalized; null when the read gave no number. */
function expectedInt(read: Read): number | null {
  if (read.kind !== "value") return null;
  const rounded = Math.round(read.value);
  return Object.is(rounded, -0) ? 0 : rounded;
}

function checkInt(actual: number | null, read: Read): void {
  if (read.kind !== "value") {
    expect(actual).toBeNull();
  } else if (actual !== null) {
    expect(actual).toBe(expectedInt(read));
  }
}

describe("Property 1: collected environment is always valid and rounded", () => {
  it("returns a schema-valid snapshot with rounded numbers and null for absent or throwing APIs", async () => {
    await fc.assert(
      fc.asyncProperty(stateArb, async (state) => {
        const env = await collectEnvironment(buildWindow(state), { hintsTimeoutMs: 1 });

        expect(EnvironmentSchema.safeParse(env).success).toBe(true);

        checkInt(env.viewportWidth, state.innerWidth);
        checkInt(env.viewportHeight, state.innerHeight);
        checkInt(env.scrollX, state.scrollX);
        checkInt(env.scrollY, state.scrollY);
        if (state.screenPresent) {
          checkInt(env.screenWidth, state.screenWidth);
          checkInt(env.screenHeight, state.screenHeight);
        } else {
          expect(env.screenWidth).toBeNull();
          expect(env.screenHeight).toBeNull();
        }

        const ratio = state.devicePixelRatio;
        if (ratio.kind !== "value") {
          expect(env.devicePixelRatio).toBeNull();
        } else if (env.devicePixelRatio !== null) {
          expect(env.devicePixelRatio).toBe(Math.round(ratio.value * 100) / 100);
        }

        if (state.userAgent.kind !== "value") expect(env.userAgent).toBeNull();
        if (state.language.kind !== "value") expect(env.language).toBeNull();
        if (state.maxTouchPoints.kind !== "value") expect(env.touchSupport).toBeNull();
        if (state.media === "absent" || state.media === "throws") {
          expect(env.colorScheme).toBeNull();
        }
        // No Intl on the simulated window.
        expect(env.timeZone).toBeNull();
      }),
      { numRuns: 200 },
    );
  });
});
