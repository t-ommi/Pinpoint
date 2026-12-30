// Feature: feedback-improvements, Property 4: Environment display rows and copy text are complete
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  environmentRows,
  environmentText,
  UNKNOWN_VALUE,
  type EnvironmentSnapshot,
} from "../src/environment";
import { environmentArb } from "./arbitraries/environment";

/** Displayed fields in the fixed display order of Req 3.1 (userAgent goes in the copy text only). */
const DISPLAY_ORDER = [
  "browserName",
  "browserVersion",
  "osName",
  "osVersion",
  "viewportWidth",
  "viewportHeight",
  "screenWidth",
  "screenHeight",
  "devicePixelRatio",
  "scrollX",
  "scrollY",
  "language",
  "timeZone",
  "colorScheme",
  "touchSupport",
] as const satisfies readonly (keyof EnvironmentSnapshot)[];

/** Text a non-null value is expected to appear as. Booleans read as Yes / No. */
function valueText(value: string | number | boolean): string {
  return typeof value === "boolean" ? (value ? "Yes" : "No") : String(value);
}

const viewportArb = fc.record({
  width: fc.integer({ min: 1, max: 100_000 }),
  height: fc.integer({ min: 1, max: 100_000 }),
});

describe("Property 4: Environment display rows and copy text are complete", () => {
  /** **Validates: Requirements 3.1, 3.2, 3.4** */
  it("rows cover every displayed field in order and the copy text contains all of them", () => {
    fc.assert(
      fc.property(environmentArb, fc.webUrl(), viewportArb, (env, url, viewport) => {
        const rows = environmentRows(env);

        // One row per displayed field, each with a distinct label.
        expect(rows).toHaveLength(DISPLAY_ORDER.length);
        const labels = rows.map((r) => r.label);
        expect(new Set(labels).size).toBe(labels.length);

        DISPLAY_ORDER.forEach((field, i) => {
          const value = env[field];
          const row = rows[i]!;
          if (value === null) {
            expect(row.value).toBe(UNKNOWN_VALUE);
          } else {
            expect(row.value).toContain(valueText(value));
          }
        });

        const text = environmentText(env, url, viewport);
        for (const { label, value } of rows) {
          expect(text).toContain(label);
          expect(text).toContain(value);
        }
        if (env.userAgent !== null) expect(text).toContain(env.userAgent);
        expect(text).toContain(url);
      }),
      { numRuns: 200 },
    );
  });

  it("row labels are the same fixed sequence regardless of which fields are null", () => {
    fc.assert(
      fc.property(environmentArb, environmentArb, (a, b) => {
        expect(environmentRows(a).map((r) => r.label)).toEqual(
          environmentRows(b).map((r) => r.label),
        );
      }),
      { numRuns: 100 },
    );
  });
});
