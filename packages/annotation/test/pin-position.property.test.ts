// Feature: pinpoint-mvp, Property 33: Pin position
// **Validates: Requirements 18.1, 18.3**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { pinPosition } from "../src/pin-renderer";

const RUNS = { numRuns: 200 };

/** Viewport-scale coordinates; rectangles can sit above or left of the viewport after scrolling. */
const coordArb = fc.double({ min: -20_000, max: 20_000, noNaN: true });
/** Element sizes, including zero and sub-pixel ones. */
const sizeArb = fc.double({ min: 0, max: 20_000, noNaN: true });
/** Anchor fractions as stored: in [0, 1] with at most 4 decimals (Req 13.6). */
const fractionArb = fc.integer({ min: 0, max: 10_000 }).map((n) => n / 10_000);

const rectArb = fc.record({ left: coordArb, top: coordArb, width: sizeArb, height: sizeArb });
const anchorArb = fc.record({ relativeX: fractionArb, relativeY: fractionArb });

describe("Property 33: Pin position", () => {
  it("places the Pin at left + relativeX * width, top + relativeY * height", () => {
    fc.assert(
      fc.property(rectArb, anchorArb, (rect, anchor) => {
        const point = pinPosition(rect, anchor);
        expect(point.x).toBe(rect.left + anchor.relativeX * rect.width);
        expect(point.y).toBe(rect.top + anchor.relativeY * rect.height);
        // The Pin lies inside the rectangle, within the 2 px tolerance of Req 18.1.
        expect(point.x).toBeGreaterThanOrEqual(rect.left - 2);
        expect(point.x).toBeLessThanOrEqual(rect.left + rect.width + 2);
        expect(point.y).toBeGreaterThanOrEqual(rect.top - 2);
        expect(point.y).toBeLessThanOrEqual(rect.top + rect.height + 2);
      }),
      RUNS,
    );
  });

  it("moves the Pin by exactly the element's displacement (scroll or layout shift, Req 18.3)", () => {
    fc.assert(
      fc.property(
        rectArb,
        anchorArb,
        fc.double({ min: -5_000, max: 5_000, noNaN: true }),
        fc.double({ min: -5_000, max: 5_000, noNaN: true }),
        (rect, anchor, dx, dy) => {
          const before = pinPosition(rect, anchor);
          const after = pinPosition({ ...rect, left: rect.left + dx, top: rect.top + dy }, anchor);
          expect(Math.abs(after.x - (before.x + dx))).toBeLessThanOrEqual(2);
          expect(Math.abs(after.y - (before.y + dy))).toBeLessThanOrEqual(2);
        },
      ),
      RUNS,
    );
  });
});
