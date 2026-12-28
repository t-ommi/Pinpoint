import * as z from "zod";
import {
  MAX_ANCHOR_BYTES,
  parseAnchorValue,
  printAnchor,
  utf8ByteLength,
  type Anchor,
} from "./anchor";
import type { Result } from "./result";

/** Maximum printed size of an Area without its Content_Anchors, in UTF-8 bytes (Req 5.3, assumed). */
export const MAX_AREA_BYTES = 8192;
/** Maximum number of vertices in one polygon of `shape` (Req 5.3, assumed). */
export const MAX_POLYGON_VERTICES = 64;
/** Minimum number of vertices in one polygon of `shape`. */
export const MIN_POLYGON_VERTICES = 3;
/** Maximum number of Arrows in one Area (Req 5.3, 15.12, assumed). */
export const MAX_ARROWS = 10;
/** Maximum number of Content_Anchors in one Area (Req 19.2, assumed). */
export const MAX_CONTENT_ANCHORS = 3;
/** Lowest and highest value allowed in a Content_Anchor `box` (assumed). */
export const CONTENT_ANCHOR_BOX_MIN = -1;
export const CONTENT_ANCHOR_BOX_MAX = 2;

/**
 * Maximum size of Area JSON text accepted by `parseArea`, in UTF-8 bytes: the geometry limit plus
 * room for each Content_Anchor's Anchor (bounded by `MAX_ANCHOR_BYTES`), its `box` and separators.
 * The geometry and each Anchor are still checked against their own limits after parsing.
 */
export const MAX_AREA_TEXT_BYTES = MAX_AREA_BYTES + MAX_CONTENT_ANCHORS * (MAX_ANCHOR_BYTES + 256);

/** `[x, y, w, h]` as fractions of the Reference_Anchor element's border box. */
export type AreaBox = readonly [x: number, y: number, w: number, h: number];
/** One polygon as a flat `[x0, y0, x1, y1, ...]` list of fractions, 3 to 64 vertices. */
export type AreaPolygon = readonly number[];
/** One Arrow from `(x1, y1)` to `(x2, y2)`, the arrowhead at the end point. */
export type AreaArrow = readonly [x1: number, y1: number, x2: number, y2: number];

/** An Anchor for a descendant of a broad Reference element, with that element's box (Req 19.2). */
export interface ContentAnchor {
  readonly anchor: Anchor;
  /** The Content_Anchor element's box in Reference fractions, each value in [-1, 2]. */
  readonly box: AreaBox;
}

/** Area version 1 (Req 5.2). Coordinates are fractions of the Reference_Anchor element's box. */
export interface AreaV1 {
  readonly version: 1;
  /** Bounding box of `shape` and `arrows`; `w` and `h` are greater than 0. */
  readonly box: AreaBox;
  /** Polygons filled with the even-odd rule; may be empty when `arrows` is not. */
  readonly shape: readonly AreaPolygon[];
  /** Arrows; may be empty when `shape` is not. */
  readonly arrows: readonly AreaArrow[];
  /** 1 to 3 Content_Anchors, absent (never empty) after parsing. */
  readonly contentAnchors?: readonly ContentAnchor[];
}

export type AreaErrorReason =
  | "too_large"
  | "invalid_json"
  | "unsupported_version"
  | "unknown_field"
  | "invalid_field"
  | "empty_area";

export interface AreaError {
  readonly type: "InvalidArea";
  readonly reason: AreaErrorReason;
  /** Path of the first failing field; empty when the failure concerns the whole input. */
  readonly path: readonly (string | number)[];
}

const fraction = z.number().min(0).max(1);
const positiveFraction = z.number().gt(0).max(1);
const contentBoxValue = z.number().min(CONTENT_ANCHOR_BOX_MIN).max(CONTENT_ANCHOR_BOX_MAX);
const positiveContentBoxValue = z.number().gt(0).max(CONTENT_ANCHOR_BOX_MAX);

const AreaStructureSchema = z
  .object({
    version: z.literal(1),
    box: z.tuple([fraction, fraction, positiveFraction, positiveFraction]),
    shape: z.array(
      z
        .array(fraction)
        .min(MIN_POLYGON_VERTICES * 2)
        .max(MAX_POLYGON_VERTICES * 2)
        .refine((flat) => flat.length % 2 === 0, "A polygon needs an x and y for every vertex"),
    ),
    arrows: z.array(z.tuple([fraction, fraction, fraction, fraction])).max(MAX_ARROWS),
    contentAnchors: z
      .array(
        z
          .object({
            // Checked by the Anchor_Parser after the structure passes, so its reasons are kept.
            anchor: z.unknown(),
            box: z.tuple([
              contentBoxValue,
              contentBoxValue,
              positiveContentBoxValue,
              positiveContentBoxValue,
            ]),
          })
          .strict(),
      )
      .max(MAX_CONTENT_ANCHORS)
      .optional(),
  })
  .strict();

function fail(
  reason: AreaErrorReason,
  path: readonly (string | number)[] = [],
): Result<AreaV1, AreaError> {
  return { ok: false, error: { type: "InvalidArea", reason, path } };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validates an already-parsed value, such as an Area read from a JSON database column or a request
 * body (Req 5.3, 15.12, 19.2). Checks run in this order: `version`, structure and ranges,
 * `empty_area`, geometry size, then each Content_Anchor's Anchor. An Anchor the Anchor_Parser
 * rejects keeps that parser's `reason`, with its path under `["contentAnchors", i, "anchor"]`.
 * An empty `contentAnchors` array is accepted and left out of the result.
 */
export function parseAreaValue(value: unknown): Result<AreaV1, AreaError> {
  if (!isPlainObject(value)) return fail("invalid_field");
  // Version first, so that a future format reports `unsupported_version` instead of field errors.
  if (!("version" in value)) return fail("invalid_field", ["version"]);
  if (value.version !== 1) return fail("unsupported_version", ["version"]);

  const parsed = AreaStructureSchema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    if (!issue) return fail("invalid_field");
    const path = issue.path.filter((p): p is string | number => typeof p !== "symbol");
    if (issue.code === "unrecognized_keys") {
      const key = issue.keys[0];
      return fail("unknown_field", key === undefined ? path : [...path, key]);
    }
    return fail("invalid_field", path);
  }

  const data = parsed.data;
  if (data.shape.length === 0 && data.arrows.length === 0) return fail("empty_area");

  const geometry: AreaV1 = {
    version: 1,
    box: data.box,
    shape: data.shape,
    arrows: data.arrows,
  };
  if (utf8ByteLength(printArea(geometry)) > MAX_AREA_BYTES) return fail("too_large");

  const contentAnchors: ContentAnchor[] = [];
  for (const [index, entry] of (data.contentAnchors ?? []).entries()) {
    const path = ["contentAnchors", index, "anchor"] as const;
    const anchor = parseAnchorValue(entry.anchor);
    if (!anchor.ok) return fail(anchor.error.reason, [...path, ...anchor.error.path]);
    if (utf8ByteLength(printAnchor(anchor.value)) > MAX_ANCHOR_BYTES) {
      return fail("too_large", path);
    }
    contentAnchors.push({ anchor: anchor.value, box: entry.box });
  }

  return {
    ok: true,
    value: contentAnchors.length === 0 ? geometry : { ...geometry, contentAnchors },
  };
}

/** Parses and validates Area JSON text (Req 5.3). */
export function parseArea(text: string): Result<AreaV1, AreaError> {
  if (utf8ByteLength(text) > MAX_AREA_TEXT_BYTES) return fail("too_large");
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    return fail("invalid_json");
  }
  return parseAreaValue(value);
}

const positiveZero = (n: number): number => (Object.is(n, -0) ? 0 : n);
const printNumbers = (values: readonly number[]): string =>
  JSON.stringify(values.map(positiveZero));

/**
 * Serializes an Area with keys in the fixed order `version, box, shape, arrows, contentAnchors`
 * and no whitespace, so equal Areas always give identical text (Req 5.4). `contentAnchors` is left
 * out when absent or empty, each Content_Anchor's Anchor is printed by `printAnchor`, and `-0`
 * prints as `0`.
 */
export function printArea(area: AreaV1): string {
  const shape = area.shape.map(printNumbers).join(",");
  const arrows = area.arrows.map(printNumbers).join(",");
  let text =
    `{"version":${area.version},"box":${printNumbers(area.box)}` +
    `,"shape":[${shape}],"arrows":[${arrows}]`;
  if (area.contentAnchors !== undefined && area.contentAnchors.length > 0) {
    const entries = area.contentAnchors.map(
      (entry) => `{"anchor":${printAnchor(entry.anchor)},"box":${printNumbers(entry.box)}}`,
    );
    text += `,"contentAnchors":[${entries.join(",")}]`;
  }
  return `${text}}`;
}

/** Any value, validated and output by the Area_Parser, for request bodies (Req 6.1). */
export const AreaFieldSchema = z.unknown().transform((value, ctx): AreaV1 => {
  const result = parseAreaValue(value);
  if (result.ok) return result.value;
  ctx.addIssue({
    code: "custom",
    message: `Invalid area (${result.error.reason})`,
    input: value,
  });
  return z.NEVER;
});
