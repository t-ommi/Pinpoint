import * as z from "zod";
import type { Result } from "./result";

/** Maximum size of Anchor JSON text accepted by `parseAnchor`, in UTF-8 bytes (Req 14.3, assumed). */
export const MAX_ANCHOR_BYTES = 4096;

/** Stable attribute keys in the order the printer writes them and the resolver checks them. */
export const STABLE_ATTRIBUTE_KEYS = ["data-review-id", "data-testid", "id"] as const;

export const StableAttributesSchema = z
  .object({
    "data-review-id": z.string().min(1).max(256).optional(),
    "data-testid": z.string().min(1).max(256).optional(),
    id: z.string().min(1).max(256).optional(),
  })
  .strict();

/** Anchor version 1 (Req 14.1, 14.2). */
export const AnchorV1Schema = z
  .object({
    version: z.literal(1),
    tagName: z.string().min(1).max(64),
    selector: z.string().min(1).max(1024),
    stableAttributes: StableAttributesSchema,
    ariaLabel: z.string().max(256).nullable(),
    textExcerpt: z.string().max(120).nullable(),
    relativeX: z.number().min(0).max(1),
    relativeY: z.number().min(0).max(1),
    viewportWidth: z.number().int().min(1).max(100_000),
    viewportHeight: z.number().int().min(1).max(100_000),
  })
  .strict();

export type StableAttributes = z.infer<typeof StableAttributesSchema>;
export type Anchor = z.infer<typeof AnchorV1Schema>;

export type AnchorErrorReason =
  "too_large" | "invalid_json" | "unsupported_version" | "unknown_field" | "invalid_field";

export interface AnchorError {
  readonly type: "InvalidAnchor";
  readonly reason: AnchorErrorReason;
  /** Path of the first failing field; empty when the failure concerns the whole input. */
  readonly path: readonly (string | number)[];
}

/**
 * Number of bytes `text` takes in UTF-8. Lone surrogates count as 3 bytes, matching the U+FFFD
 * replacement that `TextEncoder` writes for them.
 */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    if (unit < 0x80) bytes += 1;
    else if (unit < 0x800) bytes += 2;
    else if (unit >= 0xd800 && unit <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else {
        bytes += 3;
      }
    } else bytes += 3;
  }
  return bytes;
}

function fail(
  reason: AnchorErrorReason,
  path: readonly (string | number)[] = [],
): Result<Anchor, AnchorError> {
  return { ok: false, error: { type: "InvalidAnchor", reason, path } };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validates an already-parsed value, such as an Anchor read from a JSON database column or a
 * request body (Req 14.4, 14.7, 14.9).
 */
export function parseAnchorValue(value: unknown): Result<Anchor, AnchorError> {
  if (!isPlainObject(value)) return fail("invalid_field");
  // Version first, so that a future format reports `unsupported_version` instead of field errors.
  if (!("version" in value)) return fail("invalid_field", ["version"]);
  if (value.version !== 1) return fail("unsupported_version", ["version"]);

  const parsed = AnchorV1Schema.safeParse(value);
  if (parsed.success) return { ok: true, value: parsed.data };

  const issue = parsed.error.issues[0];
  if (!issue) return fail("invalid_field");
  const path = issue.path.filter((p): p is string | number => typeof p !== "symbol");
  if (issue.code === "unrecognized_keys") {
    const key = issue.keys[0];
    return fail("unknown_field", key === undefined ? path : [...path, key]);
  }
  return fail("invalid_field", path);
}

/** Parses and validates Anchor JSON text (Req 14.3, 14.4). */
export function parseAnchor(text: string): Result<Anchor, AnchorError> {
  if (utf8ByteLength(text) > MAX_ANCHOR_BYTES) return fail("too_large");
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    return fail("invalid_json");
  }
  return parseAnchorValue(value);
}

const positiveZero = (n: number): number => (Object.is(n, -0) ? 0 : n);

/**
 * Serializes an Anchor with keys in a fixed order and no whitespace, so equal Anchors always give
 * identical text (Req 14.5, 14.6). Absent `stableAttributes` keys are left out; `-0` prints as `0`.
 */
export function printAnchor(anchor: Anchor): string {
  const stableAttributes: Record<string, string> = {};
  for (const key of STABLE_ATTRIBUTE_KEYS) {
    const value = anchor.stableAttributes[key];
    if (value !== undefined) stableAttributes[key] = value;
  }
  return JSON.stringify({
    version: anchor.version,
    tagName: anchor.tagName,
    selector: anchor.selector,
    stableAttributes,
    ariaLabel: anchor.ariaLabel,
    textExcerpt: anchor.textExcerpt,
    relativeX: positiveZero(anchor.relativeX),
    relativeY: positiveZero(anchor.relativeY),
    viewportWidth: positiveZero(anchor.viewportWidth),
    viewportHeight: positiveZero(anchor.viewportHeight),
  });
}
