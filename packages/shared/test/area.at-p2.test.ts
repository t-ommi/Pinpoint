// Feature: annotation-tools, Property 2: Area parser rejects invalid input
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  AreaFieldSchema,
  CONTENT_ANCHOR_BOX_MAX,
  CONTENT_ANCHOR_BOX_MIN,
  MAX_AREA_BYTES,
  MAX_AREA_TEXT_BYTES,
  MAX_ARROWS,
  MAX_CONTENT_ANCHORS,
  MAX_POLYGON_VERTICES,
  parseArea,
  parseAreaValue,
  printAnchor,
  printArea,
  utf8ByteLength,
  type AreaErrorReason,
  type AreaV1,
} from "../src/index";
import { anchorArb } from "./arbitraries/anchor";
import {
  areaArb,
  areaArrowArb,
  areaCoordArb,
  areaGeometryArb,
  contentAnchorArb,
} from "./arbitraries/area";

type JsonObject = Record<string, unknown>;
type Path = readonly (string | number)[];

interface Mutation {
  readonly value: JsonObject;
  readonly reason: AreaErrorReason;
  readonly path: Path;
}

const NUM_RUNS = 100;
const AREA_KEYS = ["version", "box", "shape", "arrows", "contentAnchors"] as const;
const CONTENT_ANCHOR_KEYS = ["anchor", "box"] as const;
const ANCHOR_KEYS = [
  "version",
  "tagName",
  "selector",
  "stableAttributes",
  "ariaLabel",
  "textExcerpt",
  "relativeX",
  "relativeY",
  "viewportWidth",
  "viewportHeight",
] as const;

/** A valid Area as the plain object `JSON.parse` returns for its printed text. */
const toObject = (area: AreaV1): JsonObject => JSON.parse(printArea(area)) as JsonObject;

const areaObjectArb: fc.Arbitrary<JsonObject> = areaArb.map(toObject);

/** Valid Areas with 1 to 3 Content_Anchors, for mutations inside a Content_Anchor. */
const areaWithAnchorsArb: fc.Arbitrary<JsonObject> = fc
  .tuple(
    areaGeometryArb,
    fc.array(contentAnchorArb, { minLength: 1, maxLength: MAX_CONTENT_ANCHORS }),
  )
  .map(([area, contentAnchors]) => toObject({ ...area, contentAnchors }));

/** Sets an own enumerable property, so keys such as `__proto__` become real keys. */
function setOwn(target: JsonObject, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

const unknownKeyArb = (known: readonly string[]): fc.Arbitrary<string> =>
  fc
    .oneof(
      fc.string({ maxLength: 12 }),
      fc.constantFrom("__proto__", "constructor", "Version", "Box", "color", "contentanchors", ""),
    )
    .filter((key) => !known.includes(key));

/** Numbers below `min` or above `max`, including the infinities. */
const outsideArb = (min: number, max: number): fc.Arbitrary<number> =>
  fc
    .oneof(
      fc.double({ min: -1e6, max: min, noNaN: true, minExcluded: true, maxExcluded: true }),
      fc.double({ min: max, max: 1e6, noNaN: true, minExcluded: true, maxExcluded: true }),
      fc.constantFrom(Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY),
    )
    .filter((n) => n < min || n > max); // Drops -0, which fast-check orders below 0.

const contentAnchorsOf = (area: JsonObject): JsonObject[] => area.contentAnchors as JsonObject[];

/** Replaces `contentAnchors[index]` with `entry` in a copy of `area`. */
function withContentAnchor(area: JsonObject, index: number, entry: JsonObject): JsonObject {
  const contentAnchors = [...contentAnchorsOf(area)];
  contentAnchors[index] = entry;
  return { ...area, contentAnchors };
}

const RequestBodySchema = z.object({ area: AreaFieldSchema });

/**
 * Asserts that the Area_Parser rejects `value` with `reason` at `path`, both as a value and as JSON
 * text, and that `AreaFieldSchema` reports the `area` field with that reason. The text size check
 * runs first in `parseArea`, so text over `MAX_AREA_TEXT_BYTES` must report `too_large` at `[]`.
 */
function expectRejected({ value, reason, path }: Mutation): void {
  const result = parseAreaValue(value);
  expect(result.ok).toBe(false);
  expect("value" in result).toBe(false);
  if (!result.ok) expect(result.error).toEqual({ type: "InvalidArea", reason, path });

  const text = JSON.stringify(value);
  const fromText = parseArea(text);
  expect(fromText.ok).toBe(false);
  if (!fromText.ok) {
    if (utf8ByteLength(text) > MAX_AREA_TEXT_BYTES) {
      expect(fromText.error).toEqual({ type: "InvalidArea", reason: "too_large", path: [] });
    } else {
      expect(fromText.error).toEqual({ type: "InvalidArea", reason, path });
    }
  }

  const field = RequestBodySchema.safeParse({ area: value });
  expect(field.success).toBe(false);
  const issue = field.error?.issues[0];
  expect(issue?.path).toEqual(["area"]);
  expect(issue?.message).toBe(`Invalid area (${reason})`);
}

// ---- Mutations -----------------------------------------------------------------------------

const unknownFieldArb: fc.Arbitrary<Mutation> = fc.oneof(
  fc
    .tuple(areaObjectArb, unknownKeyArb(AREA_KEYS), fc.jsonValue({ maxDepth: 1 }))
    .map(([area, key, extra]) => {
      const value = { ...area };
      setOwn(value, key, extra);
      return { value, reason: "unknown_field" as const, path: [key] };
    }),
  areaWithAnchorsArb.chain((area) =>
    fc
      .tuple(
        fc.nat({ max: contentAnchorsOf(area).length - 1 }),
        unknownKeyArb(CONTENT_ANCHOR_KEYS),
        fc.jsonValue({ maxDepth: 1 }),
      )
      .map(([index, key, extra]) => {
        const entry = { ...contentAnchorsOf(area)[index] };
        setOwn(entry, key, extra);
        return {
          value: withContentAnchor(area, index, entry),
          reason: "unknown_field" as const,
          path: ["contentAnchors", index, key],
        };
      }),
  ),
);

const wrongVersionArb: fc.Arbitrary<Mutation> = fc
  .tuple(
    areaObjectArb,
    fc.jsonValue({ maxDepth: 1 }).filter((v) => v !== 1),
  )
  .map(([area, version]) => ({
    value: { ...area, version },
    reason: "unsupported_version" as const,
    path: ["version"],
  }));

/** One number of `box`, a polygon or an Arrow set outside [0, 1]. */
const coordinateOutsideArb: fc.Arbitrary<Mutation> = areaObjectArb.chain((area) => {
  const shape = area.shape as number[][];
  const arrows = area.arrows as number[][];
  const targets: fc.Arbitrary<Path>[] = [fc.nat({ max: 3 }).map((k) => ["box", k])];
  if (shape.length > 0) {
    targets.push(
      fc
        .nat({ max: shape.length - 1 })
        .chain((i) => fc.nat({ max: shape[i]!.length - 1 }).map((j) => ["shape", i, j])),
    );
  }
  if (arrows.length > 0) {
    targets.push(
      fc
        .tuple(fc.nat({ max: arrows.length - 1 }), fc.nat({ max: 3 }))
        .map(([i, j]) => ["arrows", i, j]),
    );
  }
  return fc.tuple(fc.oneof(...targets), outsideArb(0, 1)).map(([path, n]): Mutation => {
    const value = { ...area };
    if (path[0] === "box") {
      const box = [...(area.box as number[])];
      box[path[1] as number] = n;
      value.box = box;
    } else {
      const list = (area[path[0] as string] as number[][]).map((item) => [...item]);
      list[path[1] as number]![path[2] as number] = n;
      value[path[0] as string] = list;
    }
    return { value, reason: "invalid_field", path };
  });
});

const contentBoxOutsideArb: fc.Arbitrary<Mutation> = areaWithAnchorsArb.chain((area) =>
  fc
    .tuple(
      fc.nat({ max: contentAnchorsOf(area).length - 1 }),
      fc.nat({ max: 3 }),
      outsideArb(CONTENT_ANCHOR_BOX_MIN, CONTENT_ANCHOR_BOX_MAX),
    )
    .map(([index, k, n]) => {
      const entry = contentAnchorsOf(area)[index]!;
      const box = [...(entry.box as number[])];
      box[k] = n;
      return {
        value: withContentAnchor(area, index, { ...entry, box }),
        reason: "invalid_field" as const,
        path: ["contentAnchors", index, "box", k],
      };
    }),
);

/** A polygon of 65 to 80 vertices inserted anywhere in `shape`. */
const tooManyVerticesArb: fc.Arbitrary<Mutation> = areaObjectArb.chain((area) => {
  const shape = area.shape as number[][];
  return fc
    .tuple(
      fc.nat({ max: shape.length }),
      fc
        .integer({ min: MAX_POLYGON_VERTICES + 1, max: MAX_POLYGON_VERTICES + 16 })
        .chain((n) => fc.array(areaCoordArb, { minLength: n * 2, maxLength: n * 2 })),
    )
    .map(([index, polygon]) => ({
      value: { ...area, shape: [...shape.slice(0, index), polygon, ...shape.slice(index)] },
      reason: "invalid_field" as const,
      path: ["shape", index],
    }));
});

const tooManyArrowsArb: fc.Arbitrary<Mutation> = fc
  .tuple(
    areaObjectArb,
    fc.array(areaArrowArb, { minLength: MAX_ARROWS + 1, maxLength: MAX_ARROWS + 5 }),
  )
  .map(([area, arrows]) => ({
    value: { ...area, arrows: arrows.map((arrow) => [...arrow]) },
    reason: "invalid_field" as const,
    path: ["arrows"],
  }));

const tooManyContentAnchorsArb: fc.Arbitrary<Mutation> = fc
  .tuple(
    areaGeometryArb,
    fc.array(contentAnchorArb, {
      minLength: MAX_CONTENT_ANCHORS + 1,
      maxLength: MAX_CONTENT_ANCHORS + 3,
    }),
  )
  .map(([area, contentAnchors]) => ({
    value: toObject({ ...area, contentAnchors }),
    reason: "invalid_field" as const,
    path: ["contentAnchors"],
  }));

/** A Content_Anchor `anchor` the Anchor_Parser rejects, with its reason and path. */
interface AnchorMutation {
  readonly anchor: unknown;
  readonly reason: AreaErrorReason;
  readonly path: Path;
}

const anchorObjectArb: fc.Arbitrary<JsonObject> = anchorArb.map(
  (anchor) => JSON.parse(printAnchor(anchor)) as JsonObject,
);

/** Valid by the Anchor schema, but over `MAX_ANCHOR_BYTES` when printed (3-byte characters). */
const oversizedAnchorArb: fc.Arbitrary<JsonObject> = anchorObjectArb.map((anchor) => ({
  ...anchor,
  selector: "中".repeat(1024),
  ariaLabel: "中".repeat(256),
  textExcerpt: "中".repeat(120),
}));

const invalidAnchorArb: fc.Arbitrary<AnchorMutation> = fc.oneof(
  fc
    .constantFrom<unknown>(null, "anchor", 42, true, [])
    .map((anchor) => ({ anchor, reason: "invalid_field" as const, path: [] })),
  fc.tuple(anchorObjectArb, fc.constantFrom(...ANCHOR_KEYS)).map(([anchor, key]) => {
    const copy = { ...anchor };
    delete copy[key];
    return { anchor: copy, reason: "invalid_field" as const, path: [key] };
  }),
  fc
    .tuple(anchorObjectArb, unknownKeyArb(ANCHOR_KEYS), fc.jsonValue({ maxDepth: 1 }))
    .map(([anchor, key, extra]) => {
      const copy = { ...anchor };
      setOwn(copy, key, extra);
      return { anchor: copy, reason: "unknown_field" as const, path: [key] };
    }),
  fc
    .tuple(
      anchorObjectArb,
      fc.jsonValue({ maxDepth: 1 }).filter((v) => v !== 1),
    )
    .map(([anchor, version]) => ({
      anchor: { ...anchor, version },
      reason: "unsupported_version" as const,
      path: ["version"],
    })),
  fc
    .tuple(anchorObjectArb, fc.constantFrom("relativeX", "relativeY"), outsideArb(0, 1))
    .map(([anchor, key, n]) => ({
      anchor: { ...anchor, [key]: n },
      reason: "invalid_field" as const,
      path: [key],
    })),
  oversizedAnchorArb.map((anchor) => ({ anchor, reason: "too_large" as const, path: [] })),
);

const invalidContentAnchorArb: fc.Arbitrary<Mutation> = areaWithAnchorsArb.chain((area) =>
  fc
    .tuple(fc.nat({ max: contentAnchorsOf(area).length - 1 }), invalidAnchorArb)
    .map(([index, { anchor, reason, path }]) => ({
      value: withContentAnchor(area, index, { ...contentAnchorsOf(area)[index], anchor }),
      reason,
      path: ["contentAnchors", index, "anchor", ...path],
    })),
);

const emptyAreaArb: fc.Arbitrary<Mutation> = areaObjectArb.map((area) => ({
  value: { ...area, shape: [], arrows: [] },
  reason: "empty_area" as const,
  path: [],
}));

/** Polygons of 64 valid vertices appended to `shape` until the geometry exceeds the limit. */
const geometryTooLargeArb: fc.Arbitrary<Mutation> = fc
  .tuple(
    areaObjectArb,
    fc.array(areaCoordArb, {
      minLength: MAX_POLYGON_VERTICES * 2,
      maxLength: MAX_POLYGON_VERTICES * 2,
    }),
  )
  .map(([area, filler]) => {
    const shape = [...(area.shape as number[][])];
    const geometryBytes = () =>
      utf8ByteLength(
        printArea({
          version: 1,
          box: area.box as unknown as AreaV1["box"],
          shape,
          arrows: area.arrows as AreaV1["arrows"],
        }),
      );
    while (geometryBytes() <= MAX_AREA_BYTES) shape.push(filler);
    return { value: { ...area, shape }, reason: "too_large" as const, path: [] };
  });

describe("Property 2: Area parser rejects invalid input", () => {
  /** **Validates: Requirements 5.3, 12.4, 15.12, 19.2** */
  it("rejects an unknown key in an Area or a Content_Anchor", () => {
    fc.assert(fc.property(unknownFieldArb, expectRejected), { numRuns: NUM_RUNS });
  });

  /** **Validates: Requirements 5.3, 12.4, 15.12, 19.2** */
  it("rejects a version other than 1", () => {
    fc.assert(fc.property(wrongVersionArb, expectRejected), { numRuns: NUM_RUNS });
  });

  /** **Validates: Requirements 5.3, 12.4, 15.12, 19.2** */
  it("rejects a box, polygon or Arrow coordinate outside [0, 1]", () => {
    fc.assert(fc.property(coordinateOutsideArb, expectRejected), { numRuns: NUM_RUNS });
  });

  /** **Validates: Requirements 5.3, 12.4, 15.12, 19.2** */
  it("rejects a Content_Anchor box value outside [-1, 2]", () => {
    fc.assert(fc.property(contentBoxOutsideArb, expectRejected), { numRuns: NUM_RUNS });
  });

  /** **Validates: Requirements 5.3, 12.4, 15.12, 19.2** */
  it("rejects a polygon of more than 64 vertices", () => {
    fc.assert(fc.property(tooManyVerticesArb, expectRejected), { numRuns: NUM_RUNS });
  });

  /** **Validates: Requirements 5.3, 12.4, 15.12, 19.2** */
  it("rejects more than 10 Arrows", () => {
    fc.assert(fc.property(tooManyArrowsArb, expectRejected), { numRuns: NUM_RUNS });
  });

  /** **Validates: Requirements 5.3, 12.4, 15.12, 19.2** */
  it("rejects more than 3 Content_Anchors", () => {
    fc.assert(fc.property(tooManyContentAnchorsArb, expectRejected), { numRuns: NUM_RUNS });
  });

  /** **Validates: Requirements 5.3, 12.4, 15.12, 19.2** */
  it("rejects a Content_Anchor whose Anchor is invalid, keeping the Anchor_Parser reason", () => {
    fc.assert(fc.property(invalidContentAnchorArb, expectRejected), { numRuns: NUM_RUNS });
  });

  /** **Validates: Requirements 5.3, 12.4, 15.12, 19.2** */
  it("rejects an Area whose shape and arrows are both empty", () => {
    fc.assert(fc.property(emptyAreaArb, expectRejected), { numRuns: NUM_RUNS });
  });

  /** **Validates: Requirements 5.3, 12.4, 15.12, 19.2** */
  it("rejects geometry over 8192 bytes", () => {
    fc.assert(fc.property(geometryTooLargeArb, expectRejected), { numRuns: NUM_RUNS });
  });
});
