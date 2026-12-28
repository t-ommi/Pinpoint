// Feature: annotation-tools, Property 24: Area Pin placement
// **Validates: Requirements 7.2, 15.8**
//
// For any Area placement and viewport, the Pin is at the placed top-left of `box` when that point
// is inside the viewport (edges included). Otherwise, when any part of `box` is visible, it is
// clamped into the viewport with an 8 px margin. When no part is visible, it is hidden (null).
// The expected result comes from an independent model that classifies the box by interval
// overlap per axis and clamps to the inset viewport. `markupPinPosition` routes a placed Area
// through the same rule and keeps the placement's `moved` flag; a null placement uses the mvp
// element position.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  AREA_PIN_MARGIN_PX,
  areaPinPosition,
  markupPinPosition,
  type PinPoint,
  type PinRect,
} from "../src/pin-renderer";
import type { AreaPlacement } from "../src/render/markup-resolver";

const RUNS = { numRuns: 200 };
const MARGIN = 8;

type Viewport = { width: number; height: number };

/** Viewports from small phones to large desktops. */
const viewportArb: fc.Arbitrary<Viewport> = fc.record({
  width: fc.integer({ min: 50, max: 2560 }),
  height: fc.integer({ min: 50, max: 1600 }),
});

/**
 * One axis of a box for a viewport axis of `size`: a start and a length. Starts mix free values
 * with the edge cases (0, size, -length) so the inside, partly visible and hidden cases and their
 * boundaries are all hit.
 */
function axisArb(size: number): fc.Arbitrary<{ start: number; length: number }> {
  return fc
    .double({ min: 0, max: 2000, noNaN: true })
    .chain((length) =>
      fc
        .oneof(
          fc.double({ min: -3000, max: size + 3000, noNaN: true }),
          fc.double({ min: -length - 50, max: size + 50, noNaN: true }),
          fc.constantFrom(0, size, -length, size + 0.5, -length - 0.5, -0.5),
        )
        .map((start) => ({ start, length })),
    );
}

const caseArb = viewportArb.chain((viewport) =>
  fc.tuple(axisArb(viewport.width), axisArb(viewport.height)).map(([x, y]) => ({
    viewport,
    box: { left: x.start, top: y.start, width: x.length, height: y.length } as PinRect,
  })),
);

/** Independent model of Property 24. */
function model(box: PinRect, vp: Viewport): PinPoint | null {
  const inRange = (v: number, size: number) => v >= 0 && v <= size;
  // Closed intervals [start, start + length] and [0, size] share a point.
  const overlaps = (start: number, length: number, size: number) =>
    start <= size && start + length >= 0;
  if (inRange(box.left, vp.width) && inRange(box.top, vp.height)) {
    return { x: box.left, y: box.top };
  }
  if (!overlaps(box.left, box.width, vp.width) || !overlaps(box.top, box.height, vp.height)) {
    return null;
  }
  const inset = (v: number, size: number) => Math.min(size - MARGIN, Math.max(MARGIN, v));
  return { x: inset(box.left, vp.width), y: inset(box.top, vp.height) };
}

function placementOf(box: PinRect, moved: boolean): AreaPlacement {
  return {
    toPx: (x, y) => ({ x: box.left + x * box.width, y: box.top + y * box.height }),
    box: { left: box.left, top: box.top, width: box.width, height: box.height },
    moved,
    contentIndex: null,
  };
}

describe("Property 24: Area Pin placement", () => {
  it("uses an 8 px margin", () => {
    expect(AREA_PIN_MARGIN_PX).toBe(MARGIN);
  });

  it("places the Pin at the top-left, clamps it while partly visible, and hides it otherwise", () => {
    fc.assert(
      fc.property(caseArb, ({ box, viewport }) => {
        const expected = model(box, viewport);
        const actual = areaPinPosition(box, viewport);
        expect(actual).toEqual(expected);
        if (actual !== null) {
          // A shown Pin is always inside the viewport.
          expect(actual.x).toBeGreaterThanOrEqual(0);
          expect(actual.x).toBeLessThanOrEqual(viewport.width);
          expect(actual.y).toBeGreaterThanOrEqual(0);
          expect(actual.y).toBeLessThanOrEqual(viewport.height);
        }
      }),
      RUNS,
    );
  });

  it("markupPinPosition applies the rule to a placed Area and keeps its moved flag", () => {
    fc.assert(
      fc.property(caseArb, fc.boolean(), ({ box, viewport }, moved) => {
        const elementRect: PinRect = { left: 10, top: 20, width: 100, height: 50 };
        const anchor = { relativeX: 0.5, relativeY: 0.5 };
        const result = markupPinPosition(placementOf(box, moved), elementRect, anchor, viewport);
        expect(result).toEqual({ point: model(box, viewport), moved });
      }),
      RUNS,
    );
  });

  it("markupPinPosition puts the Pin at the element for a null placement", () => {
    const rectArb: fc.Arbitrary<PinRect> = fc.record({
      left: fc.double({ min: -2000, max: 2000, noNaN: true }),
      top: fc.double({ min: -2000, max: 2000, noNaN: true }),
      width: fc.double({ min: 0, max: 2000, noNaN: true }),
      height: fc.double({ min: 0, max: 2000, noNaN: true }),
    });
    const unit = fc.double({ min: 0, max: 1, noNaN: true });
    fc.assert(
      fc.property(rectArb, unit, unit, viewportArb, (rect, relativeX, relativeY, viewport) => {
        const result = markupPinPosition(null, rect, { relativeX, relativeY }, viewport);
        expect(result).toEqual({
          point: { x: rect.left + relativeX * rect.width, y: rect.top + relativeY * rect.height },
          moved: false,
        });
      }),
      RUNS,
    );
  });
});
