// Feature: annotation-tools, Property 1: Area print and parse round trip
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseArea, parseAreaValue, printArea, type AreaV1 } from "../src/index";
import { areaArb } from "./arbitraries/area";

describe("Property 1: Area print and parse round trip", () => {
  /** **Validates: Requirements 5.1, 5.4, 14.1, 19.11** */
  it("parseArea(printArea(a)) equals a, and printing the result gives identical text", () => {
    fc.assert(
      fc.property(areaArb, (area: AreaV1) => {
        const printed = printArea(area);
        const parsed = parseArea(printed);
        expect(parsed).toMatchObject({ ok: true });
        if (!parsed.ok) return;

        // `toEqual`, not `toStrictEqual`: fast-check records have a null prototype, while
        // `JSON.parse` returns plain objects. Field values are what Req 5.4 compares.
        expect(parsed.value).toEqual(area);
        expect(printArea(parsed.value)).toBe(printed);

        // The same Area read from a JSON column goes through `parseAreaValue` directly.
        const fromValue = parseAreaValue(JSON.parse(printed) as unknown);
        expect(fromValue).toMatchObject({ ok: true });
        if (!fromValue.ok) return;
        expect(fromValue.value).toEqual(area);
        expect(printArea(fromValue.value)).toBe(printed);
      }),
      { numRuns: 200 },
    );
  });
});
