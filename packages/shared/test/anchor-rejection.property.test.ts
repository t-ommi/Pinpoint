// Feature: pinpoint-mvp, Property 25: Anchor parser rejects invalid input
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  MAX_ANCHOR_BYTES,
  STABLE_ATTRIBUTE_KEYS,
  parseAnchor,
  printAnchor,
  utf8ByteLength,
  type AnchorErrorReason,
} from "../src/index";
import { anchorArb } from "./arbitraries/anchor";

type JsonObject = Record<string, unknown>;
type Path = readonly (string | number)[];

const TOP_LEVEL_KEYS = [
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
type TopLevelKey = (typeof TOP_LEVEL_KEYS)[number];
type StableKey = (typeof STABLE_ATTRIBUTE_KEYS)[number];

/** A valid Anchor as the plain object `JSON.parse` returns for its printed text. */
const anchorObjectArb: fc.Arbitrary<JsonObject> = anchorArb.map(
  (anchor) => JSON.parse(printAnchor(anchor)) as JsonObject,
);

/** Sets an own enumerable property, so keys such as `__proto__` become real JSON keys. */
function setOwn(target: JsonObject, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function withField(obj: JsonObject, key: string, value: unknown): JsonObject {
  const copy = { ...obj };
  setOwn(copy, key, value);
  return copy;
}

function withStableField(obj: JsonObject, key: string, value: unknown): JsonObject {
  const attrs = { ...(obj.stableAttributes as JsonObject) };
  setOwn(attrs, key, value);
  return withField(obj, "stableAttributes", attrs);
}

/**
 * Asserts that `parseAnchor(text)` returns a typed error and no Anchor. The size check runs
 * first, so a mutation that also pushes the text past `MAX_ANCHOR_BYTES` must report `too_large`.
 */
function expectRejected(text: string, reason: AnchorErrorReason, path: Path): void {
  const result = parseAnchor(text);
  expect(result.ok).toBe(false);
  expect("value" in result).toBe(false);
  if (result.ok) return;
  expect(result.error.type).toBe("InvalidAnchor");
  if (utf8ByteLength(text) > MAX_ANCHOR_BYTES) {
    expect(result.error.reason).toBe("too_large");
    expect(result.error.path).toEqual([]);
  } else {
    expect(result.error.reason).toBe(reason);
    expect(result.error.path).toEqual(path);
  }
}

// ---- Wrong-type values ---------------------------------------------------------------------

type JsonKind = "string" | "number" | "boolean" | "null" | "array" | "object";
const ALL_KINDS: readonly JsonKind[] = ["string", "number", "boolean", "null", "array", "object"];

const valueOfKind: Record<JsonKind, fc.Arbitrary<unknown>> = {
  string: fc.string({ maxLength: 10 }),
  number: fc.double({ noNaN: true, noDefaultInfinity: true }),
  boolean: fc.boolean(),
  null: fc.constant(null),
  array: fc.array(fc.integer(), { maxLength: 3 }),
  object: fc.dictionary(fc.string({ maxLength: 5 }), fc.integer(), { maxKeys: 3 }),
};

const wrongValueArb = (allowed: readonly JsonKind[]): fc.Arbitrary<unknown> =>
  fc.oneof(...ALL_KINDS.filter((k) => !allowed.includes(k)).map((k) => valueOfKind[k]));

const ALLOWED_KINDS: Record<Exclude<TopLevelKey, "version">, readonly JsonKind[]> = {
  tagName: ["string"],
  selector: ["string"],
  stableAttributes: ["object"],
  ariaLabel: ["string", "null"],
  textExcerpt: ["string", "null"],
  relativeX: ["number"],
  relativeY: ["number"],
  viewportWidth: ["number"],
  viewportHeight: ["number"],
};

// ---- Out-of-bound values -------------------------------------------------------------------

const asciiOfLength = (min: number, max: number): fc.Arbitrary<string> =>
  fc.integer({ min, max }).map((n) => "a".repeat(n));

const fractionOutOfBoundsArb = fc.oneof(
  fc.double({ min: -1e6, max: -Number.MIN_VALUE, noNaN: true }),
  fc.double({ min: 1 + Number.EPSILON, max: 1e6, noNaN: true }),
);

const viewportOutOfBoundsArb = fc.oneof(
  fc.integer({ min: -1_000_000, max: 0 }),
  fc.integer({ min: 100_001, max: 1_000_000_000 }),
  fc.double({ min: 1, max: 100_000, noNaN: true }).filter((n) => !Number.isInteger(n)),
);

const OUT_OF_BOUNDS: Record<
  Exclude<TopLevelKey, "version" | "stableAttributes">,
  fc.Arbitrary<unknown>
> = {
  tagName: fc.oneof(fc.constant(""), asciiOfLength(65, 80)),
  selector: fc.oneof(fc.constant(""), asciiOfLength(1025, 1040)),
  ariaLabel: asciiOfLength(257, 270),
  textExcerpt: asciiOfLength(121, 130),
  relativeX: fractionOutOfBoundsArb,
  relativeY: fractionOutOfBoundsArb,
  viewportWidth: viewportOutOfBoundsArb,
  viewportHeight: viewportOutOfBoundsArb,
};
const stableValueOutOfBoundsArb = fc.oneof(fc.constant(""), asciiOfLength(257, 270));

// ---- Unknown keys --------------------------------------------------------------------------

const unknownKeyArb = (known: readonly string[]): fc.Arbitrary<string> =>
  fc
    .oneof(
      fc.string({ maxLength: 12 }),
      fc.constantFrom("__proto__", "constructor", "Version", "tagname", "ID", "data-id", ""),
    )
    .filter((k) => !known.includes(k));

describe("Property 25: Anchor parser rejects invalid input", () => {
  /** **Validates: Requirements 14.4, 14.8, 28.8** */
  it("rejects an Anchor with a required field removed", () => {
    fc.assert(
      fc.property(anchorObjectArb, fc.constantFrom(...TOP_LEVEL_KEYS), (obj, key) => {
        const copy = { ...obj };
        delete copy[key];
        expectRejected(JSON.stringify(copy), "invalid_field", [key]);
      }),
      { numRuns: 200 },
    );
  });

  /** **Validates: Requirements 14.4, 14.8, 28.8** */
  it("rejects an Anchor with a field of the wrong type", () => {
    const topLevelKeys = Object.keys(ALLOWED_KINDS) as (keyof typeof ALLOWED_KINDS)[];
    const mutationArb = fc.oneof(
      fc
        .constantFrom(...topLevelKeys)
        .chain((key) =>
          wrongValueArb(ALLOWED_KINDS[key]).map((value) => ({ key, value, nested: false })),
        ),
      fc
        .constantFrom(...STABLE_ATTRIBUTE_KEYS)
        .chain((key: StableKey) =>
          wrongValueArb(["string"]).map((value) => ({ key, value, nested: true })),
        ),
    );
    fc.assert(
      fc.property(anchorObjectArb, mutationArb, (obj, { key, value, nested }) => {
        if (nested) {
          expectRejected(JSON.stringify(withStableField(obj, key, value)), "invalid_field", [
            "stableAttributes",
            key,
          ]);
        } else {
          expectRejected(JSON.stringify(withField(obj, key, value)), "invalid_field", [key]);
        }
      }),
      { numRuns: 200 },
    );
  });

  /** **Validates: Requirements 14.4, 14.8, 28.8** */
  it("rejects an Anchor with a value outside its bounds", () => {
    const topLevelKeys = Object.keys(OUT_OF_BOUNDS) as (keyof typeof OUT_OF_BOUNDS)[];
    const mutationArb = fc.oneof(
      fc
        .constantFrom(...topLevelKeys)
        .chain((key) => OUT_OF_BOUNDS[key].map((value) => ({ key, value, nested: false }))),
      fc
        .constantFrom(...STABLE_ATTRIBUTE_KEYS)
        .chain((key: StableKey) =>
          stableValueOutOfBoundsArb.map((value) => ({ key, value, nested: true })),
        ),
    );
    fc.assert(
      fc.property(anchorObjectArb, mutationArb, (obj, { key, value, nested }) => {
        if (nested) {
          expectRejected(JSON.stringify(withStableField(obj, key, value)), "invalid_field", [
            "stableAttributes",
            key,
          ]);
        } else {
          expectRejected(JSON.stringify(withField(obj, key, value)), "invalid_field", [key]);
        }
      }),
      { numRuns: 200 },
    );
  });

  /** **Validates: Requirements 14.4, 14.8, 28.8** */
  it("rejects an Anchor containing an unknown field", () => {
    const mutationArb = fc.oneof(
      fc
        .tuple(unknownKeyArb(TOP_LEVEL_KEYS), fc.jsonValue({ maxDepth: 1 }))
        .map(([key, value]) => ({ key, value, nested: false })),
      fc
        .tuple(unknownKeyArb(STABLE_ATTRIBUTE_KEYS), fc.jsonValue({ maxDepth: 1 }))
        .map(([key, value]) => ({ key, value, nested: true })),
    );
    fc.assert(
      fc.property(anchorObjectArb, mutationArb, (obj, { key, value, nested }) => {
        if (nested) {
          expectRejected(JSON.stringify(withStableField(obj, key, value)), "unknown_field", [
            "stableAttributes",
            key,
          ]);
        } else {
          expectRejected(JSON.stringify(withField(obj, key, value)), "unknown_field", [key]);
        }
      }),
      { numRuns: 200 },
    );
  });

  /** **Validates: Requirements 14.4, 14.8, 28.8** */
  it("rejects an Anchor whose version is not 1", () => {
    const versionArb = fc.jsonValue({ maxDepth: 1 }).filter((v) => v !== 1);
    fc.assert(
      fc.property(anchorObjectArb, versionArb, (obj, version) => {
        expectRejected(JSON.stringify(withField(obj, "version", version)), "unsupported_version", [
          "version",
        ]);
      }),
      { numRuns: 200 },
    );
  });

  /** **Validates: Requirements 14.4, 14.8, 28.8** */
  it("rejects otherwise valid Anchor text padded beyond 4,096 UTF-8 bytes", () => {
    fc.assert(
      fc.property(
        anchorArb,
        fc.integer({ min: MAX_ANCHOR_BYTES + 1, max: MAX_ANCHOR_BYTES + 2048 }),
        fc.constantFrom("start", "end", "inside"),
        (anchor, targetBytes, where) => {
          const printed = printAnchor(anchor);
          const padding = " ".repeat(Math.max(0, targetBytes - utf8ByteLength(printed)));
          const text =
            where === "start"
              ? padding + printed
              : where === "end"
                ? printed + padding
                : `{${padding}${printed.slice(1)}`;
          expect(utf8ByteLength(text)).toBeGreaterThan(MAX_ANCHOR_BYTES);
          expect(JSON.parse(text)).toEqual(JSON.parse(printed));
          expectRejected(text, "too_large", []);
        },
      ),
      { numRuns: 200 },
    );
  });

  /** **Validates: Requirements 14.4, 14.8, 28.8** */
  it("rejects Anchor text with corrupted JSON syntax", () => {
    const corruptArb = anchorArb.chain((anchor) => {
      const printed = printAnchor(anchor);
      return fc.oneof(
        // Any strict prefix of a JSON object leaves the object unclosed.
        fc.integer({ min: 0, max: printed.length - 1 }).map((n) => printed.slice(0, n)),
        fc.constantFrom("}", ",", "]", "{", "x").map((tail) => printed + tail),
        fc.constant(`${printed.slice(0, -1)},}`),
        fc.constant(printed.replace('"', "'")),
      );
    });
    fc.assert(
      fc.property(corruptArb, (text) => {
        expect(() => JSON.parse(text) as unknown).toThrow();
        expectRejected(text, "invalid_json", []);
      }),
      { numRuns: 200 },
    );
  });
});
