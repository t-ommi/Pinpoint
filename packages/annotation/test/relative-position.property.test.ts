// Feature: pinpoint-mvp, Property 23: Relative click position
// **Validates: Requirements 13.6**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { computeRelative } from "../src/anchor-generator";

const RUNS = { numRuns: 200 };

/** Page-scale coordinates, so subtraction and division stay well inside double precision. */
const coordArb = fc.double({ min: -20_000, max: 20_000, noNaN: true });
/** Positive finite sizes, including sub-pixel ones. */
const positiveSizeArb = fc.double({ min: 0.001, max: 20_000, noNaN: true });
/** Sizes that must fall back to 0.5: zero (both signs), negative, and non-finite. */
const degenerateSizeArb = fc.oneof(
  fc.constantFrom(0, -0, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY),
  fc.double({ min: -20_000, max: -0.001, noNaN: true }),
);
const sizeArb = fc.oneof(positiveSizeArb, degenerateSizeArb);

/** Independent model of Req 13.6 for one axis. */
function expectedAxis(click: number, origin: number, size: number): number {
  if (!(Number.isFinite(size) && size > 0)) return 0.5;
  const ratio = (click - origin) / size;
  const clamped = ratio < 0 ? 0 : ratio > 1 ? 1 : ratio;
  return Math.round(clamped * 10_000) / 10_000 + 0;
}

function hasAtMostFourDecimals(value: number): boolean {
  const scaled = value * 10_000;
  return Math.abs(scaled - Math.round(scaled)) < 1e-6;
}

describe("Property 23: Relative click position", () => {
  it("returns values in [0, 1] with at most 4 decimals matching the clamped, rounded ratio", () => {
    fc.assert(
      fc.property(
        coordArb,
        coordArb,
        coordArb,
        coordArb,
        sizeArb,
        sizeArb,
        (x, y, left, top, width, height) => {
          const { relativeX, relativeY } = computeRelative({ x, y }, { left, top, width, height });
          for (const value of [relativeX, relativeY]) {
            expect(Number.isFinite(value)).toBe(true);
            expect(value).toBeGreaterThanOrEqual(0);
            expect(value).toBeLessThanOrEqual(1);
            expect(Object.is(value, -0)).toBe(false);
            expect(hasAtMostFourDecimals(value)).toBe(true);
          }
          expect(relativeX).toBe(expectedAxis(x, left, width));
          expect(relativeY).toBe(expectedAxis(y, top, height));
        },
      ),
      RUNS,
    );
  });

  it("returns 0.5 on an axis whose size is zero or not a positive finite number", () => {
    fc.assert(
      fc.property(
        coordArb,
        coordArb,
        coordArb,
        degenerateSizeArb,
        positiveSizeArb,
        (c, o, o2, bad, good) => {
          const zeroWidth = computeRelative(
            { x: c, y: c },
            { left: o, top: o2, width: bad, height: good },
          );
          expect(zeroWidth.relativeX).toBe(0.5);
          const zeroHeight = computeRelative(
            { x: c, y: c },
            { left: o, top: o2, width: good, height: bad },
          );
          expect(zeroHeight.relativeY).toBe(0.5);
        },
      ),
      RUNS,
    );
  });

  it("clamps clicks outside the rectangle to the nearest edge", () => {
    fc.assert(
      fc.property(
        coordArb,
        positiveSizeArb,
        fc.double({ min: 0.001, max: 10_000, noNaN: true }),
        (origin, size, overshoot) => {
          const rect = { left: origin, top: origin, width: size, height: size };
          const before = computeRelative({ x: origin - overshoot, y: origin - overshoot }, rect);
          const after = computeRelative(
            { x: origin + size + overshoot, y: origin + size + overshoot },
            rect,
          );
          expect(before).toEqual({ relativeX: 0, relativeY: 0 });
          expect(after).toEqual({ relativeX: 1, relativeY: 1 });
        },
      ),
      RUNS,
    );
  });
});
