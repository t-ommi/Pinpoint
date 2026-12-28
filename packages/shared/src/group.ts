import * as z from "zod";
import {
  MAX_ANCHOR_BYTES,
  parseAnchorValue,
  printAnchor,
  utf8ByteLength,
  type Anchor,
} from "./anchor";
import { parseAreaValue, printArea, type AreaV1 } from "./area";
import type { Result } from "./result";

/** One Group_Item: its Reference_Anchor and, for a painted region or Arrow, its Area. */
export interface GroupItemV1 {
  readonly anchor: Anchor;
  /** `null` for an element selection without Markup. */
  readonly area: AreaV1 | null;
}

/**
 * Group version 1 (Req 16.13). `items` holds the Group_Items after the Primary_Item, in item order.
 * The Primary_Item lives in the Feedback's own `anchor` and `area`, so `items` has at least one
 * entry; a Feedback item with one Group_Item has no Group data (Req 16.4). The number of items has
 * no limit of its own; the request body limit bounds it (Req 16.7).
 */
export interface GroupV1 {
  readonly version: 1;
  readonly items: readonly GroupItemV1[];
}

/**
 * Same reasons as the Area_Parser, without `invalid_json`: the Group is only read from parsed
 * values. A Group_Item Anchor or Area the nested parser rejects keeps that parser's reason.
 */
export type GroupErrorReason =
  "too_large" | "unsupported_version" | "unknown_field" | "invalid_field" | "empty_area";

export interface GroupError {
  readonly type: "InvalidGroup";
  readonly reason: GroupErrorReason;
  /** Path of the first failing field; empty when the failure concerns the whole input. */
  readonly path: readonly (string | number)[];
}

const GroupStructureSchema = z
  .object({
    version: z.literal(1),
    items: z
      .array(
        z
          .object({
            // Checked by the Anchor_Parser and Area_Parser after the structure passes, so their
            // reasons are kept.
            anchor: z.unknown(),
            area: z.unknown(),
          })
          .strict(),
      )
      .min(1),
  })
  .strict();

function fail(
  reason: GroupErrorReason,
  path: readonly (string | number)[] = [],
): Result<GroupV1, GroupError> {
  return { ok: false, error: { type: "InvalidGroup", reason, path } };
}

/** The nested parsers never report `invalid_json` for a parsed value; map it defensively. */
const nestedReason = (reason: GroupErrorReason | "invalid_json"): GroupErrorReason =>
  reason === "invalid_json" ? "invalid_field" : reason;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validates an already-parsed value, such as `groupItems` read from the database column or the
 * `group` field of a request body (Req 16.4, 16.13). Checks run in this order: `version`, the
 * structure (strict objects, `items` with at least one entry, `anchor` and `area` keys present),
 * then each item in order: its `anchor` through the Anchor_Parser with the 4096-byte limit, and
 * its `area`, when not `null`, through the Area_Parser. A nested failure keeps the nested reason,
 * with its path under `["items", i, "anchor"]` or `["items", i, "area"]`.
 */
export function parseGroupValue(value: unknown): Result<GroupV1, GroupError> {
  if (!isPlainObject(value)) return fail("invalid_field");
  // Version first, so that a future format reports `unsupported_version` instead of field errors.
  if (!("version" in value)) return fail("invalid_field", ["version"]);
  if (value.version !== 1) return fail("unsupported_version", ["version"]);

  const parsed = GroupStructureSchema.safeParse(value);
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

  const items: GroupItemV1[] = [];
  for (const [index, entry] of parsed.data.items.entries()) {
    const anchorPath = ["items", index, "anchor"] as const;
    const anchor = parseAnchorValue(entry.anchor);
    if (!anchor.ok) {
      return fail(nestedReason(anchor.error.reason), [...anchorPath, ...anchor.error.path]);
    }
    if (utf8ByteLength(printAnchor(anchor.value)) > MAX_ANCHOR_BYTES) {
      return fail("too_large", anchorPath);
    }

    const areaPath = ["items", index, "area"] as const;
    // A missing key is not the same as `null`: the printer always writes `area`.
    if (entry.area === undefined) return fail("invalid_field", areaPath);
    if (entry.area === null) {
      items.push({ anchor: anchor.value, area: null });
      continue;
    }
    const area = parseAreaValue(entry.area);
    if (!area.ok) return fail(nestedReason(area.error.reason), [...areaPath, ...area.error.path]);
    items.push({ anchor: anchor.value, area: area.value });
  }

  return { ok: true, value: { version: 1, items } };
}

/**
 * Serializes a Group with keys in the fixed order `version, items` and each item as
 * `anchor, area`, with no whitespace, so equal Groups always give identical text. Each `anchor` is
 * printed by `printAnchor` and each `area` by `printArea`, or as `null`.
 */
export function printGroup(group: GroupV1): string {
  const items = group.items.map(
    (item) =>
      `{"anchor":${printAnchor(item.anchor)},"area":${item.area === null ? "null" : printArea(item.area)}}`,
  );
  return `{"version":${group.version},"items":[${items.join(",")}]}`;
}

/** Any value, validated and output by the Group parser, for request bodies (Req 16.14). */
export const GroupFieldSchema = z.unknown().transform((value, ctx): GroupV1 => {
  const result = parseGroupValue(value);
  if (result.ok) return result.value;
  ctx.addIssue({
    code: "custom",
    message: `Invalid group (${result.error.reason})`,
    input: value,
  });
  return z.NEVER;
});
