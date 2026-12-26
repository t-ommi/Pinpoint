// Feature: pinpoint-mvp, Property 30: Composer placement stays in the viewport
// **Validates: Requirements 16.1**
//
// Design: for a Composer that fits within the viewport minus the 8 px margins, the placed box lies
// fully inside that area and, when a side has room, sits next to the element on the first side in
// the order right, left, below, above. The design makes no in-viewport claim for a Composer larger
// than the viewport (it cannot fit); there `placeBeside` pins the oversized axis to the top/left
// margin so the heading and first fields stay visible, which this test checks as well.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Rect } from "../src/anchor-generator";
import { COMPOSER_MARGIN_PX as M, placeBeside, type Size } from "../src/composer";

const RUNS = { numRuns: 300 };

const viewportArb: fc.Arbitrary<Size> = fc.record({
  width: fc.integer({ min: 2 * M + 1, max: 4000 }),
  height: fc.integer({ min: 2 * M + 1, max: 3000 }),
});

/** A selected element: clicked, so it lies within the viewport (zero-size allowed). */
function rectIn(viewport: Size): fc.Arbitrary<Rect> {
  return fc
    .record({
      left: fc.integer({ min: 0, max: viewport.width }),
      top: fc.integer({ min: 0, max: viewport.height }),
    })
    .chain(({ left, top }) =>
      fc.record({
        left: fc.constant(left),
        top: fc.constant(top),
        width: fc.integer({ min: 0, max: viewport.width - left }),
        height: fc.integer({ min: 0, max: viewport.height - top }),
      }),
    );
}

/** A Composer size that fits within the viewport minus the margins. */
function fittingSize(viewport: Size): fc.Arbitrary<Size> {
  return fc.record({
    width: fc.integer({ min: 1, max: viewport.width - 2 * M }),
    height: fc.integer({ min: 1, max: viewport.height - 2 * M }),
  });
}

const fittingCase = viewportArb.chain((viewport) =>
  fc.record({
    viewport: fc.constant(viewport),
    rect: rectIn(viewport),
    size: fittingSize(viewport),
  }),
);

type Side = "right" | "left" | "below" | "above";

/** Independent model of "space allows": the first side in order whose gap-separated box fits. */
function firstSideWithRoom(rect: Rect, size: Size, viewport: Size): Side | null {
  if (rect.left + rect.width + M + size.width <= viewport.width - M) return "right";
  if (rect.left - M - size.width >= M) return "left";
  if (rect.top + rect.height + M + size.height <= viewport.height - M) return "below";
  if (rect.top - M - size.height >= M) return "above";
  return null;
}

describe("Property 30: Composer placement stays in the viewport", () => {
  it("keeps a fitting Composer inside the viewport minus margins, next to the element when space allows", () => {
    fc.assert(
      fc.property(fittingCase, ({ viewport, rect, size }) => {
        const pos = placeBeside(rect, size, viewport);

        expect(Number.isFinite(pos.left) && Number.isFinite(pos.top)).toBe(true);
        expect(pos.left).toBeGreaterThanOrEqual(M);
        expect(pos.top).toBeGreaterThanOrEqual(M);
        expect(pos.left + size.width).toBeLessThanOrEqual(viewport.width - M);
        expect(pos.top + size.height).toBeLessThanOrEqual(viewport.height - M);

        const side = firstSideWithRoom(rect, size, viewport);
        if (side === "right") expect(pos.left).toBe(rect.left + rect.width + M);
        if (side === "left") expect(pos.left + size.width).toBe(rect.left - M);
        if (side === "below") expect(pos.top).toBe(rect.top + rect.height + M);
        if (side === "above") expect(pos.top + size.height).toBe(rect.top - M);
      }),
      RUNS,
    );
  });

  it("pins an axis on which the Composer is larger than the viewport to the top/left margin", () => {
    const oversizedCase = viewportArb.chain((viewport) =>
      fc.record({
        viewport: fc.constant(viewport),
        rect: rectIn(viewport),
        size: fc.record({
          width: fc.integer({ min: 1, max: viewport.width * 2 }),
          height: fc.integer({ min: 1, max: viewport.height * 2 }),
        }),
      }),
    );
    fc.assert(
      fc.property(oversizedCase, ({ viewport, rect, size }) => {
        const pos = placeBeside(rect, size, viewport);
        const wideFits = size.width <= viewport.width - 2 * M;
        const tallFits = size.height <= viewport.height - 2 * M;
        if (wideFits) {
          expect(pos.left).toBeGreaterThanOrEqual(M);
          expect(pos.left + size.width).toBeLessThanOrEqual(viewport.width - M);
        } else {
          expect(pos.left).toBe(M);
        }
        if (tallFits) {
          expect(pos.top).toBeGreaterThanOrEqual(M);
          expect(pos.top + size.height).toBeLessThanOrEqual(viewport.height - M);
        } else {
          expect(pos.top).toBe(M);
        }
      }),
      RUNS,
    );
  });
});
