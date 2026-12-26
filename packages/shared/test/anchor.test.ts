import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  MAX_ANCHOR_BYTES,
  parseAnchor,
  parseAnchorValue,
  printAnchor,
  utf8ByteLength,
  type Anchor,
} from "../src/index";
import { anchorArb, reorderedAnchorArb } from "./arbitraries/anchor";

const base: Anchor = {
  version: 1,
  tagName: "button",
  selector: "main > button:nth-of-type(1)",
  stableAttributes: { id: "cta", "data-testid": "hero-cta" },
  ariaLabel: null,
  textExcerpt: "Get started",
  relativeX: 0.5,
  relativeY: 1,
  viewportWidth: 1280,
  viewportHeight: 720,
};

const json = (value: unknown): string => JSON.stringify(value);

function errorOf(text: string) {
  const result = parseAnchor(text);
  if (result.ok) throw new Error("expected parseAnchor to fail");
  return result.error;
}

describe("printAnchor", () => {
  it("writes keys in fixed order without whitespace", () => {
    expect(printAnchor(base)).toBe(
      '{"version":1,"tagName":"button","selector":"main > button:nth-of-type(1)",' +
        '"stableAttributes":{"data-testid":"hero-cta","id":"cta"},"ariaLabel":null,' +
        '"textExcerpt":"Get started","relativeX":0.5,"relativeY":1,' +
        '"viewportWidth":1280,"viewportHeight":720}',
    );
  });

  it("prints -0 as 0", () => {
    const printed = printAnchor({ ...base, relativeX: -0 });
    expect(printed).toContain('"relativeX":0,');
    const parsed = parseAnchor(printed);
    expect(parsed.ok && Object.is(parsed.value.relativeX, 0)).toBe(true);
  });

  it("gives identical text for equal Anchors with different key orders", () => {
    fc.assert(
      fc.property(
        anchorArb.chain((a) => fc.tuple(fc.constant(a), reorderedAnchorArb(a))),
        ([a, b]) => printAnchor(a) === printAnchor(b),
      ),
      { numRuns: 50 },
    );
  });
});

describe("parseAnchor", () => {
  it("round-trips a valid Anchor", () => {
    expect(parseAnchor(printAnchor(base))).toEqual({ ok: true, value: base });
  });

  it("accepts generated Anchors, including boundary and multi-byte values", () => {
    fc.assert(
      fc.property(anchorArb, (a) => {
        const result = parseAnchor(printAnchor(a));
        expect(result).toEqual({ ok: true, value: a });
      }),
      { numRuns: 50 },
    );
  });

  it("rejects text over 4,096 UTF-8 bytes even when it is otherwise valid", () => {
    // JSON allows trailing whitespace, so padding changes only the size.
    const padded = printAnchor(base) + " ".repeat(MAX_ANCHOR_BYTES);
    expect(errorOf(padded)).toEqual({ type: "InvalidAnchor", reason: "too_large", path: [] });
    const exact = printAnchor(base).padEnd(MAX_ANCHOR_BYTES, " ");
    expect(parseAnchor(exact).ok).toBe(true);
  });

  it("counts UTF-8 bytes, not characters", () => {
    expect(utf8ByteLength("aé中😀")).toBe(1 + 2 + 3 + 4);
    expect(utf8ByteLength("\ud800")).toBe(3);
  });

  it("reports invalid JSON", () => {
    expect(errorOf("{").reason).toBe("invalid_json");
    expect(errorOf("").reason).toBe("invalid_json");
  });

  it("reports a version other than 1 before any other problem", () => {
    expect(errorOf(json({ version: 2 }))).toEqual({
      type: "InvalidAnchor",
      reason: "unsupported_version",
      path: ["version"],
    });
    expect(errorOf(json({ ...base, version: "1" })).reason).toBe("unsupported_version");
  });

  it("reports unknown fields with their path", () => {
    expect(errorOf(json({ ...base, extra: true }))).toMatchObject({
      reason: "unknown_field",
      path: ["extra"],
    });
    expect(errorOf(json({ ...base, stableAttributes: { class: "x" } }))).toMatchObject({
      reason: "unknown_field",
      path: ["stableAttributes", "class"],
    });
  });

  it("reports the failing field for missing, mistyped and out-of-bound values", () => {
    const { tagName: _omit, ...missing } = base;
    expect(errorOf(json(missing))).toMatchObject({ reason: "invalid_field", path: ["tagName"] });
    expect(errorOf(json({ ...base, ariaLabel: 3 })).path).toEqual(["ariaLabel"]);
    expect(errorOf(json({ ...base, relativeY: 1.01 })).path).toEqual(["relativeY"]);
    expect(errorOf(json({ ...base, viewportWidth: 1.5 })).path).toEqual(["viewportWidth"]);
    expect(errorOf(json({ ...base, textExcerpt: "x".repeat(121) })).path).toEqual(["textExcerpt"]);
    expect(errorOf(json({ ...base, stableAttributes: { id: "" } })).path).toEqual([
      "stableAttributes",
      "id",
    ]);
    expect(errorOf(json({ ...base, version: undefined })).path).toEqual(["version"]);
    expect(errorOf("[]").reason).toBe("invalid_field");
    expect(errorOf("null").reason).toBe("invalid_field");
  });
});

describe("parseAnchorValue", () => {
  it("validates an already-parsed value", () => {
    expect(parseAnchorValue({ ...base })).toEqual({ ok: true, value: base });
    const bad = parseAnchorValue({ ...base, selector: "" });
    expect(bad.ok).toBe(false);
  });
});
