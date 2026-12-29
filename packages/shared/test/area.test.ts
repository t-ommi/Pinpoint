import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  AreaFieldSchema,
  MAX_AREA_BYTES,
  parseArea,
  parseAreaValue,
  printAnchor,
  printArea,
  type Anchor,
  type AreaV1,
} from "../src/index";
import { areaArb } from "./arbitraries/area";

const anchor: Anchor = {
  version: 1,
  tagName: "section",
  selector: "main > section:nth-of-type(2)",
  stableAttributes: { id: "features" },
  ariaLabel: null,
  textExcerpt: "Features",
  relativeX: 0.5,
  relativeY: 0.5,
  viewportWidth: 1280,
  viewportHeight: 720,
};

const base: AreaV1 = {
  version: 1,
  box: [0.1, 0.2, 0.5, 0.3],
  shape: [[0.1, 0.2, 0.6, 0.2, 0.6, 0.5, 0.1, 0.5]],
  arrows: [[0.15, 0.45, 0.4, 0.25]],
};

const withAnchors: AreaV1 = {
  ...base,
  contentAnchors: [{ anchor, box: [-0.5, 0.25, 1.5, 0.5] }],
};

function errorOf(value: unknown) {
  const result = parseAreaValue(value);
  if (result.ok) throw new Error("expected parseAreaValue to fail");
  return result.error;
}

describe("printArea", () => {
  it("writes keys in fixed order without whitespace and leaves out absent Content_Anchors", () => {
    expect(printArea(base)).toBe(
      '{"version":1,"box":[0.1,0.2,0.5,0.3],"shape":[[0.1,0.2,0.6,0.2,0.6,0.5,0.1,0.5]],' +
        '"arrows":[[0.15,0.45,0.4,0.25]]}',
    );
    expect(printArea({ ...base, contentAnchors: [] })).toBe(printArea(base));
  });

  it("prints Content_Anchors last, with anchor before box in printAnchor order", () => {
    expect(printArea(withAnchors)).toBe(
      printArea(base).slice(0, -1) +
        `,"contentAnchors":[{"anchor":${printAnchor(anchor)},"box":[-0.5,0.25,1.5,0.5]}]}`,
    );
  });

  it("gives identical text for equal Areas built with a different key order", () => {
    const reordered = {
      contentAnchors: withAnchors.contentAnchors,
      arrows: base.arrows,
      shape: base.shape,
      box: base.box,
      version: 1,
    } as AreaV1;
    expect(printArea(reordered)).toBe(printArea(withAnchors));
  });

  it("prints -0 as 0", () => {
    const area: AreaV1 = { ...base, box: [-0, 0.2, 0.5, 0.3], arrows: [[-0, -0, 0.4, 0.25]] };
    expect(printArea(area)).toContain('"box":[0,0.2');
    expect(printArea(area)).toContain('"arrows":[[0,0,0.4,0.25]]');
  });
});

describe("parseArea and parseAreaValue", () => {
  it("parses printed Areas back to equal values", () => {
    expect(parseArea(printArea(base))).toEqual({ ok: true, value: base });
    expect(parseArea(printArea(withAnchors))).toEqual({ ok: true, value: withAnchors });
  });

  it("accepts boundary coordinates, Arrows only and a shape only", () => {
    expect(parseAreaValue({ ...base, box: [0, 0, 1, 1], shape: [] }).ok).toBe(true);
    expect(parseAreaValue({ ...base, arrows: [] }).ok).toBe(true);
    expect(parseAreaValue({ ...base, arrows: [[0, 1, 1, 0]] }).ok).toBe(true);
  });

  it("drops an empty contentAnchors array", () => {
    expect(parseAreaValue({ ...base, contentAnchors: [] })).toEqual({ ok: true, value: base });
  });

  it("checks the version first", () => {
    expect(errorOf({ ...base, version: 2, extra: true, shape: "x" })).toEqual({
      type: "InvalidArea",
      reason: "unsupported_version",
      path: ["version"],
    });
    expect(errorOf({ box: base.box })).toMatchObject({
      reason: "invalid_field",
      path: ["version"],
    });
    expect(errorOf([base])).toMatchObject({ reason: "invalid_field", path: [] });
  });

  it("reports unknown fields with their path", () => {
    expect(errorOf({ ...base, color: "red" })).toMatchObject({
      reason: "unknown_field",
      path: ["color"],
    });
    expect(
      errorOf({ ...base, contentAnchors: [{ anchor, box: [0, 0, 1, 1], score: 1 }] }),
    ).toMatchObject({ reason: "unknown_field", path: ["contentAnchors", 0, "score"] });
  });

  it("rejects coordinates outside [0, 1] and non-finite numbers", () => {
    expect(errorOf({ ...base, box: [1.0001, 0, 0.5, 0.5] })).toMatchObject({
      reason: "invalid_field",
      path: ["box", 0],
    });
    expect(errorOf({ ...base, box: [0, 0, 0, 0.5] })).toMatchObject({ path: ["box", 2] });
    expect(errorOf({ ...base, shape: [[0, 0, 1, 0, 1, -0.1]] })).toMatchObject({
      reason: "invalid_field",
      path: ["shape", 0, 5],
    });
    expect(errorOf({ ...base, arrows: [[0, 0, 1, Infinity]] })).toMatchObject({
      reason: "invalid_field",
      path: ["arrows", 0, 3],
    });
  });

  it("rejects polygons outside 3 to 64 vertices or with an odd value count", () => {
    const vertices = (n: number) => Array.from({ length: n * 2 }, () => 0.5);
    expect(parseAreaValue({ ...base, shape: [vertices(64)] }).ok).toBe(true);
    expect(errorOf({ ...base, shape: [vertices(65)] })).toMatchObject({ path: ["shape", 0] });
    expect(errorOf({ ...base, shape: [vertices(2)] })).toMatchObject({ path: ["shape", 0] });
    expect(errorOf({ ...base, shape: [[...vertices(3), 0.5]] })).toMatchObject({
      reason: "invalid_field",
      path: ["shape", 0],
    });
  });

  it("rejects more than 10 Arrows and more than 3 Content_Anchors", () => {
    const arrow = [0, 0, 1, 1];
    expect(parseAreaValue({ ...base, arrows: Array(10).fill(arrow) }).ok).toBe(true);
    expect(errorOf({ ...base, arrows: Array(11).fill(arrow) })).toMatchObject({
      reason: "invalid_field",
      path: ["arrows"],
    });
    const entry = { anchor, box: [0, 0, 1, 1] };
    expect(parseAreaValue({ ...base, contentAnchors: Array(3).fill(entry) }).ok).toBe(true);
    expect(errorOf({ ...base, contentAnchors: Array(4).fill(entry) })).toMatchObject({
      reason: "invalid_field",
      path: ["contentAnchors"],
    });
  });

  it("allows Content_Anchor boxes in [-1, 2] only", () => {
    const at = (box: number[]) => ({ ...base, contentAnchors: [{ anchor, box }] });
    expect(parseAreaValue(at([-1, -1, 2, 2])).ok).toBe(true);
    expect(errorOf(at([-1.0001, 0, 1, 1]))).toMatchObject({
      reason: "invalid_field",
      path: ["contentAnchors", 0, "box", 0],
    });
    expect(errorOf(at([0, 0, 2.0001, 1]))).toMatchObject({
      path: ["contentAnchors", 0, "box", 2],
    });
    expect(errorOf(at([0, 0, 1, 0]))).toMatchObject({ path: ["contentAnchors", 0, "box", 3] });
  });

  it("validates each Content_Anchor with the Anchor_Parser", () => {
    const at = (value: unknown) => ({
      ...base,
      contentAnchors: [{ anchor: value, box: [0, 0, 1, 1] }],
    });
    expect(errorOf(at({ ...anchor, relativeX: 2 }))).toEqual({
      type: "InvalidArea",
      reason: "invalid_field",
      path: ["contentAnchors", 0, "anchor", "relativeX"],
    });
    expect(errorOf(at({ ...anchor, extra: 1 }))).toMatchObject({
      reason: "unknown_field",
      path: ["contentAnchors", 0, "anchor", "extra"],
    });
    expect(errorOf(at({ ...anchor, version: 2 }))).toMatchObject({
      reason: "unsupported_version",
      path: ["contentAnchors", 0, "anchor", "version"],
    });
    expect(
      errorOf(
        at({
          ...anchor,
          selector: "中".repeat(1024),
          textExcerpt: "中".repeat(120),
          ariaLabel: "中".repeat(256),
        }),
      ),
    ).toMatchObject({
      reason: "too_large",
      path: ["contentAnchors", 0, "anchor"],
    });
  });

  it("rejects an Area with neither a polygon nor an Arrow", () => {
    expect(errorOf({ ...base, shape: [], arrows: [] })).toEqual({
      type: "InvalidArea",
      reason: "empty_area",
      path: [],
    });
  });

  it("limits the geometry to 8192 bytes, not counting Content_Anchors", () => {
    const polygon = Array.from({ length: 128 }, () => 0.1234);
    const shapeOf = (count: number) => Array.from({ length: count }, () => polygon);
    // Each polygon prints as 128 * 7 bytes; find the largest count within the limit.
    let count = 1;
    while (printArea({ ...base, shape: shapeOf(count + 1) }).length <= MAX_AREA_BYTES) count++;
    const fits = { ...base, shape: shapeOf(count) };
    expect(parseAreaValue(fits).ok).toBe(true);
    expect(parseAreaValue({ ...fits, contentAnchors: [{ anchor, box: [0, 0, 1, 1] }] }).ok).toBe(
      true,
    );
    expect(errorOf({ ...base, shape: shapeOf(count + 1) })).toMatchObject({
      reason: "too_large",
      path: [],
    });
  });

  it("reports invalid JSON and oversized text", () => {
    expect(parseArea("{")).toMatchObject({ ok: false, error: { reason: "invalid_json" } });
    expect(parseArea(" ".repeat(30_000))).toMatchObject({
      ok: false,
      error: { reason: "too_large" },
    });
  });
});

describe("AreaFieldSchema", () => {
  it("outputs the parsed Area and reports the reason on failure", () => {
    expect(AreaFieldSchema.parse({ ...base, contentAnchors: [] })).toEqual(base);
    const result = AreaFieldSchema.safeParse({ ...base, shape: [], arrows: [] });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe("Invalid area (empty_area)");
  });
});

describe("Area arbitraries", () => {
  it("generate Areas the parser accepts", () => {
    for (const area of fc.sample(areaArb, 50)) {
      expect(parseAreaValue(area)).toEqual({ ok: true, value: area });
    }
  });
});
