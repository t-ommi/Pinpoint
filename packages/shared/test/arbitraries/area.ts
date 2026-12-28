// fast-check generators for Area objects, shared by the Area_Parser and Area_Printer tests
// (Properties 1 and 2) and the Group generators.
//
// Coordinates are rounded to 4 decimal places, the rule the Area generation uses, with the
// boundary values forced often. Every generated Area is valid: at least one polygon or Arrow, box
// width and height above 0, and printed geometry within `MAX_AREA_BYTES`. `box` is generated
// independently of `shape` and `arrows`; the parser does not require it to match them.
import * as fc from "fast-check";
import {
  CONTENT_ANCHOR_BOX_MAX,
  CONTENT_ANCHOR_BOX_MIN,
  MAX_AREA_BYTES,
  MAX_ARROWS,
  MAX_CONTENT_ANCHORS,
  MAX_POLYGON_VERTICES,
  MIN_POLYGON_VERTICES,
  printArea,
  utf8ByteLength,
  type AreaArrow,
  type AreaBox,
  type AreaPolygon,
  type AreaV1,
  type ContentAnchor,
} from "../../src/index";
import { anchorArb } from "./anchor";

/** Rounds to 4 decimal places and never returns `-0`. */
export const round4 = (n: number): number => {
  const rounded = Math.round(n * 10_000) / 10_000;
  return Object.is(rounded, -0) ? 0 : rounded;
};

/** 4-decimal values in [min, max], with `min`, `max` and the `forced` values generated often. */
const roundedArb = (min: number, max: number, forced: readonly number[]): fc.Arbitrary<number> =>
  fc.oneof(
    { weight: 1, arbitrary: fc.constantFrom(...forced) },
    {
      weight: 4,
      arbitrary: fc
        .double({ min, max, noNaN: true, noDefaultInfinity: true })
        .map(round4)
        .map((n) => Math.min(max, Math.max(min, n))),
    },
  );

/** Coordinates in [0, 1], including exactly 0 and 1. */
export const areaCoordArb: fc.Arbitrary<number> = roundedArb(0, 1, [0, 1]);

/** Box widths and heights in (0, 1], including 1 and the smallest 4-decimal step. */
const positiveCoordArb: fc.Arbitrary<number> = roundedArb(0.0001, 1, [0.0001, 1]);

export const areaBoxArb: fc.Arbitrary<AreaBox> = fc.tuple(
  areaCoordArb,
  areaCoordArb,
  positiveCoordArb,
  positiveCoordArb,
);

/** Polygons of 3 to 64 vertices, with both bounds generated often. */
export const areaPolygonArb: fc.Arbitrary<AreaPolygon> = fc
  .oneof(
    fc.constant(MIN_POLYGON_VERTICES),
    fc.constant(MAX_POLYGON_VERTICES),
    fc.integer({ min: MIN_POLYGON_VERTICES, max: MAX_POLYGON_VERTICES }),
  )
  .chain((vertices) =>
    fc.array(areaCoordArb, { minLength: vertices * 2, maxLength: vertices * 2 }),
  );

export const areaArrowArb: fc.Arbitrary<AreaArrow> = fc.tuple(
  areaCoordArb,
  areaCoordArb,
  areaCoordArb,
  areaCoordArb,
);

/** Up to 8 polygons; eight 64-vertex polygons of 4-decimal values fit in `MAX_AREA_BYTES`. */
const shapeArb = (minLength: number): fc.Arbitrary<AreaPolygon[]> =>
  fc.array(areaPolygonArb, { minLength, maxLength: 8 });

/** 0 to 10 Arrows, with 10 generated often. */
const arrowsArb = (minLength: number): fc.Arbitrary<AreaArrow[]> =>
  fc.oneof(
    fc.array(areaArrowArb, { minLength: MAX_ARROWS, maxLength: MAX_ARROWS }),
    fc.array(areaArrowArb, { minLength, maxLength: MAX_ARROWS }),
  );

/** Content_Anchor box values in [-1, 2]; width and height above 0. */
const contentBoxCoordArb = roundedArb(CONTENT_ANCHOR_BOX_MIN, CONTENT_ANCHOR_BOX_MAX, [
  CONTENT_ANCHOR_BOX_MIN,
  0,
  1,
  CONTENT_ANCHOR_BOX_MAX,
]);
const contentBoxSizeArb = roundedArb(0.0001, CONTENT_ANCHOR_BOX_MAX, [
  0.0001,
  1,
  CONTENT_ANCHOR_BOX_MAX,
]);

export const contentAnchorArb: fc.Arbitrary<ContentAnchor> = fc.record({
  anchor: anchorArb,
  box: fc.tuple(contentBoxCoordArb, contentBoxCoordArb, contentBoxSizeArb, contentBoxSizeArb),
});

/** Valid Areas without Content_Anchors: shape only, Arrows only, or both. */
export const areaGeometryArb: fc.Arbitrary<AreaV1> = fc
  .oneof(
    fc.tuple(shapeArb(1), fc.constant<AreaArrow[]>([])),
    fc.tuple(fc.constant<AreaPolygon[]>([]), arrowsArb(1)),
    fc.tuple(shapeArb(1), arrowsArb(1)),
  )
  .chain(([shape, arrows]) => areaBoxArb.map((box): AreaV1 => ({ version: 1, box, shape, arrows })))
  .filter((area) => utf8ByteLength(printArea(area)) <= MAX_AREA_BYTES);

/**
 * Valid Areas with 0 to 3 Content_Anchors. With 0, the `contentAnchors` key is absent, as the
 * parser returns it.
 */
export const areaArb: fc.Arbitrary<AreaV1> = fc
  .tuple(
    areaGeometryArb,
    fc.oneof(
      { weight: 2, arbitrary: fc.constant<ContentAnchor[]>([]) },
      {
        weight: 1,
        arbitrary: fc.array(contentAnchorArb, { minLength: 1, maxLength: MAX_CONTENT_ANCHORS }),
      },
    ),
  )
  .map(([area, contentAnchors]) =>
    contentAnchors.length === 0 ? area : { ...area, contentAnchors },
  );
