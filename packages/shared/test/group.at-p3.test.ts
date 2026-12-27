// Feature: annotation-tools, Property 3: Group round trip and rejection
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  GroupFieldSchema,
  MAX_ARROWS,
  parseGroupValue,
  printAnchor,
  printArea,
  printGroup,
  type GroupErrorReason,
  type GroupV1,
} from "../src/index";
import { anchorArb } from "./arbitraries/anchor";
import { areaArb, areaArrowArb } from "./arbitraries/area";
import { groupArb } from "./arbitraries/group";

type JsonObject = Record<string, unknown>;
type Path = readonly (string | number)[];

interface Mutation {
  readonly value: JsonObject;
  readonly reason: GroupErrorReason;
  readonly path: Path;
}

/** A nested value the Anchor_Parser or Area_Parser rejects, with the reason and path it reports. */
interface NestedMutation {
  readonly value: unknown;
  readonly reason: GroupErrorReason;
  readonly path: Path;
}

const NUM_RUNS = 100;
const GROUP_KEYS = ["version", "items"] as const;
const ITEM_KEYS = ["anchor", "area"] as const;
const AREA_KEYS = ["version", "box", "shape", "arrows", "contentAnchors"] as const;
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

/** A valid Group as the plain object `JSON.parse` returns for its printed text. */
const toObject = (group: GroupV1): JsonObject => JSON.parse(printGroup(group)) as JsonObject;

const groupObjectArb: fc.Arbitrary<JsonObject> = groupArb.map(toObject);

const itemsOf = (group: JsonObject): JsonObject[] => group.items as JsonObject[];

/** Replaces `items[index]` with `item` in a copy of `group`. */
function withItem(group: JsonObject, index: number, item: JsonObject): JsonObject {
  const items = [...itemsOf(group)];
  items[index] = item;
  return { ...group, items };
}

/** Picks a Group and one of its item indexes. */
const groupAndIndexArb: fc.Arbitrary<[JsonObject, number]> = groupObjectArb.chain((group) =>
  fc.tuple(fc.constant(group), fc.nat({ max: itemsOf(group).length - 1 })),
);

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
      fc.constantFrom("__proto__", "constructor", "Version", "Items", "Area", "primary", ""),
    )
    .filter((key) => !known.includes(key));

/** Numbers below 0 or above 1, including the infinities. */
const outsideUnitArb: fc.Arbitrary<number> = fc
  .oneof(
    fc.double({ min: -1e6, max: 0, noNaN: true, minExcluded: true, maxExcluded: true }),
    fc.double({ min: 1, max: 1e6, noNaN: true, minExcluded: true, maxExcluded: true }),
    fc.constantFrom(Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY),
  )
  .filter((n) => n < 0 || n > 1); // Drops -0, which fast-check orders below 0.

const notOneArb = fc.jsonValue({ maxDepth: 1 }).filter((v) => v !== 1);

// ---- Invalid nested values -----------------------------------------------------------------

const anchorObjectArb: fc.Arbitrary<JsonObject> = anchorArb.map(
  (anchor) => JSON.parse(printAnchor(anchor)) as JsonObject,
);

const invalidAnchorArb: fc.Arbitrary<NestedMutation> = fc.oneof(
  fc
    .constantFrom<unknown>(undefined, null, "anchor", 42, true, [])
    .map((value) => ({ value, reason: "invalid_field" as const, path: [] })),
  fc.tuple(anchorObjectArb, fc.constantFrom(...ANCHOR_KEYS)).map(([anchor, key]) => {
    const value = { ...anchor };
    delete value[key];
    return { value, reason: "invalid_field" as const, path: [key] };
  }),
  fc
    .tuple(anchorObjectArb, unknownKeyArb(ANCHOR_KEYS), fc.jsonValue({ maxDepth: 1 }))
    .map(([anchor, key, extra]) => {
      const value = { ...anchor };
      setOwn(value, key, extra);
      return { value, reason: "unknown_field" as const, path: [key] };
    }),
  fc.tuple(anchorObjectArb, notOneArb).map(([anchor, version]) => ({
    value: { ...anchor, version },
    reason: "unsupported_version" as const,
    path: ["version"],
  })),
  fc
    .tuple(anchorObjectArb, fc.constantFrom("relativeX", "relativeY"), outsideUnitArb)
    .map(([anchor, key, n]) => ({
      value: { ...anchor, [key]: n },
      reason: "invalid_field" as const,
      path: [key],
    })),
  // Valid by the Anchor schema, but over 4096 bytes when printed (3-byte characters).
  anchorObjectArb.map((anchor) => ({
    value: {
      ...anchor,
      selector: "中".repeat(1024),
      ariaLabel: "中".repeat(256),
      textExcerpt: "中".repeat(120),
    },
    reason: "too_large" as const,
    path: [],
  })),
);

const areaObjectArb: fc.Arbitrary<JsonObject> = areaArb.map(
  (area) => JSON.parse(printArea(area)) as JsonObject,
);

const invalidAreaArb: fc.Arbitrary<NestedMutation> = fc.oneof(
  fc
    .constantFrom<unknown>("area", 42, true, [])
    .map((value) => ({ value, reason: "invalid_field" as const, path: [] })),
  fc
    .tuple(areaObjectArb, unknownKeyArb(AREA_KEYS), fc.jsonValue({ maxDepth: 1 }))
    .map(([area, key, extra]) => {
      const value = { ...area };
      setOwn(value, key, extra);
      return { value, reason: "unknown_field" as const, path: [key] };
    }),
  fc.tuple(areaObjectArb, notOneArb).map(([area, version]) => ({
    value: { ...area, version },
    reason: "unsupported_version" as const,
    path: ["version"],
  })),
  fc.tuple(areaObjectArb, fc.nat({ max: 3 }), outsideUnitArb).map(([area, k, n]) => {
    const box = [...(area.box as number[])];
    box[k] = n;
    return { value: { ...area, box }, reason: "invalid_field" as const, path: ["box", k] };
  }),
  fc
    .tuple(
      areaObjectArb,
      fc.array(areaArrowArb, { minLength: MAX_ARROWS + 1, maxLength: MAX_ARROWS + 5 }),
    )
    .map(([area, arrows]) => ({
      value: { ...area, arrows: arrows.map((arrow) => [...arrow]) },
      reason: "invalid_field" as const,
      path: ["arrows"],
    })),
  areaObjectArb.map((area) => ({
    value: { ...area, shape: [], arrows: [] },
    reason: "empty_area" as const,
    path: [],
  })),
);

// ---- Group mutations -----------------------------------------------------------------------

/** One item's `anchor` replaced by a value the Anchor_Parser rejects. */
const invalidItemAnchorArb: fc.Arbitrary<Mutation> = fc
  .tuple(groupAndIndexArb, invalidAnchorArb)
  .map(([[group, index], nested]) => {
    const item = { ...itemsOf(group)[index] };
    if (nested.value === undefined) delete item.anchor;
    else item.anchor = nested.value;
    return {
      value: withItem(group, index, item),
      reason: nested.reason,
      path: ["items", index, "anchor", ...nested.path],
    };
  });

/** One item's `area` replaced by a value the Area_Parser rejects, or removed. */
const invalidItemAreaArb: fc.Arbitrary<Mutation> = fc.oneof(
  fc.tuple(groupAndIndexArb, invalidAreaArb).map(([[group, index], nested]) => ({
    value: withItem(group, index, { ...itemsOf(group)[index], area: nested.value }),
    reason: nested.reason,
    path: ["items", index, "area", ...nested.path],
  })),
  groupAndIndexArb.map(([group, index]) => {
    const item = { ...itemsOf(group)[index] };
    delete item.area;
    return {
      value: withItem(group, index, item),
      reason: "invalid_field" as const,
      path: ["items", index, "area"],
    };
  }),
);

const emptyItemsArb: fc.Arbitrary<Mutation> = groupObjectArb.map((group) => ({
  value: { ...group, items: [] },
  reason: "invalid_field" as const,
  path: ["items"],
}));

const unknownKeyMutationArb: fc.Arbitrary<Mutation> = fc.oneof(
  fc
    .tuple(groupObjectArb, unknownKeyArb(GROUP_KEYS), fc.jsonValue({ maxDepth: 1 }))
    .map(([group, key, extra]) => {
      const value = { ...group };
      setOwn(value, key, extra);
      return { value, reason: "unknown_field" as const, path: [key] };
    }),
  fc
    .tuple(groupAndIndexArb, unknownKeyArb(ITEM_KEYS), fc.jsonValue({ maxDepth: 1 }))
    .map(([[group, index], key, extra]) => {
      const item = { ...itemsOf(group)[index] };
      setOwn(item, key, extra);
      return {
        value: withItem(group, index, item),
        reason: "unknown_field" as const,
        path: ["items", index, key],
      };
    }),
);

const RequestBodySchema = z.object({ group: GroupFieldSchema });

/**
 * Asserts that the Group parser rejects `value` with `reason` at `path`, and that
 * `GroupFieldSchema` reports the `group` field with that reason.
 */
function expectRejected({ value, reason, path }: Mutation): void {
  const result = parseGroupValue(value);
  expect(result.ok).toBe(false);
  expect("value" in result).toBe(false);
  if (!result.ok) expect(result.error).toEqual({ type: "InvalidGroup", reason, path });

  const field = RequestBodySchema.safeParse({ group: value });
  expect(field.success).toBe(false);
  const issue = field.error?.issues[0];
  expect(issue?.path).toEqual(["group"]);
  expect(issue?.message).toBe(`Invalid group (${reason})`);
}

describe("Property 3: Group round trip and rejection", () => {
  /** **Validates: Requirements 16.13** */
  it("print then parse returns an equal Group, and printing it again gives the same text", () => {
    fc.assert(
      fc.property(groupArb, (group) => {
        const text = printGroup(group);
        const result = parseGroupValue(JSON.parse(text));
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.value).toEqual(group);
        expect(printGroup(result.value)).toBe(text);

        const field = RequestBodySchema.safeParse({ group: JSON.parse(text) });
        expect(field.success).toBe(true);
        expect(field.data?.group).toEqual(group);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  /** **Validates: Requirements 16.13** */
  it("rejects an item whose anchor is invalid, keeping the Anchor_Parser reason", () => {
    fc.assert(fc.property(invalidItemAnchorArb, expectRejected), { numRuns: NUM_RUNS });
  });

  /** **Validates: Requirements 16.13** */
  it("rejects an item whose area is invalid or missing, keeping the Area_Parser reason", () => {
    fc.assert(fc.property(invalidItemAreaArb, expectRejected), { numRuns: NUM_RUNS });
  });

  /** **Validates: Requirements 16.13** */
  it("rejects an empty items array", () => {
    fc.assert(fc.property(emptyItemsArb, expectRejected), { numRuns: NUM_RUNS });
  });

  /** **Validates: Requirements 16.13** */
  it("rejects an unknown key in a Group or a Group_Item", () => {
    fc.assert(fc.property(unknownKeyMutationArb, expectRejected), { numRuns: NUM_RUNS });
  });
});
