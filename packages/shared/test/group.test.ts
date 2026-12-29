import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  GroupFieldSchema,
  parseGroupValue,
  printAnchor,
  printArea,
  printGroup,
  type Anchor,
  type AreaV1,
  type GroupV1,
} from "../src/index";
import { groupArb } from "./arbitraries/group";

const anchor: Anchor = {
  version: 1,
  tagName: "button",
  selector: "main > button:nth-of-type(1)",
  stableAttributes: { "data-testid": "buy" },
  ariaLabel: "Buy",
  textExcerpt: null,
  relativeX: 0.25,
  relativeY: 0.75,
  viewportWidth: 1280,
  viewportHeight: 720,
};

const area: AreaV1 = {
  version: 1,
  box: [0.1, 0.2, 0.5, 0.3],
  shape: [],
  arrows: [[0.15, 0.45, 0.4, 0.25]],
};

const group: GroupV1 = {
  version: 1,
  items: [
    { anchor, area },
    { anchor, area: null },
  ],
};

function errorOf(value: unknown) {
  const result = parseGroupValue(value);
  if (result.ok) throw new Error("expected parseGroupValue to fail");
  return result.error;
}

describe("printGroup", () => {
  it("writes version, items and each item's anchor then area, without whitespace", () => {
    expect(printGroup(group)).toBe(
      `{"version":1,"items":[{"anchor":${printAnchor(anchor)},"area":${printArea(area)}},` +
        `{"anchor":${printAnchor(anchor)},"area":null}]}`,
    );
  });

  it("gives identical text for equal Groups built with a different key order", () => {
    const reordered = {
      items: [
        { area, anchor },
        { area: null, anchor },
      ],
      version: 1,
    } as GroupV1;
    expect(printGroup(reordered)).toBe(printGroup(group));
  });
});

describe("parseGroupValue", () => {
  it("parses printed Groups back to equal values", () => {
    expect(parseGroupValue(JSON.parse(printGroup(group)))).toEqual({ ok: true, value: group });
  });

  it("checks the version first", () => {
    expect(errorOf({ version: 2, items: [], extra: 1 })).toEqual({
      type: "InvalidGroup",
      reason: "unsupported_version",
      path: ["version"],
    });
    expect(errorOf({ items: group.items })).toMatchObject({
      reason: "invalid_field",
      path: ["version"],
    });
    expect(errorOf(null)).toMatchObject({ reason: "invalid_field", path: [] });
  });

  it("rejects an empty items array", () => {
    expect(errorOf({ version: 1, items: [] })).toMatchObject({
      reason: "invalid_field",
      path: ["items"],
    });
  });

  it("reports unknown fields with their path", () => {
    expect(errorOf({ ...group, primary: 0 })).toMatchObject({
      reason: "unknown_field",
      path: ["primary"],
    });
    expect(errorOf({ version: 1, items: [{ anchor, area: null, label: "x" }] })).toMatchObject({
      reason: "unknown_field",
      path: ["items", 0, "label"],
    });
  });

  it("requires the area key, which may be null", () => {
    expect(errorOf({ version: 1, items: [{ anchor }] })).toMatchObject({
      reason: "invalid_field",
      path: ["items", 0, "area"],
    });
  });

  it("checks each item's anchor and area with their own parsers", () => {
    expect(
      errorOf({
        version: 1,
        items: [
          { anchor, area },
          { anchor: { ...anchor, relativeY: -1 }, area },
        ],
      }),
    ).toEqual({
      type: "InvalidGroup",
      reason: "invalid_field",
      path: ["items", 1, "anchor", "relativeY"],
    });
    expect(
      errorOf({ version: 1, items: [{ anchor, area: { ...area, arrows: [] } }] }),
    ).toMatchObject({ reason: "empty_area", path: ["items", 0, "area"] });
    expect(
      errorOf({ version: 1, items: [{ anchor, area: { ...area, version: 2 } }] }),
    ).toMatchObject({ reason: "unsupported_version", path: ["items", 0, "area", "version"] });
    expect(
      errorOf({
        version: 1,
        items: [
          {
            anchor: {
              ...anchor,
              selector: "中".repeat(1024),
              ariaLabel: "中".repeat(256),
              textExcerpt: "中".repeat(120),
            },
            area: null,
          },
        ],
      }),
    ).toMatchObject({ reason: "too_large", path: ["items", 0, "anchor"] });
  });
});

describe("GroupFieldSchema", () => {
  it("outputs the parsed Group and reports the reason on failure", () => {
    expect(GroupFieldSchema.parse(group)).toEqual(group);
    const result = GroupFieldSchema.safeParse({ version: 1, items: [] });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe("Invalid group (invalid_field)");
  });
});

describe("Group arbitraries", () => {
  it("generate Groups the parser accepts", () => {
    for (const value of fc.sample(groupArb, 20)) {
      expect(parseGroupValue(value)).toEqual({ ok: true, value });
    }
  });
});
