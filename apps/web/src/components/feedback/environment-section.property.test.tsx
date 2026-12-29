// @vitest-environment jsdom
// Feature: feedback-improvements, Property 5: Environment values render as literal text
// **Validates: Requirements 3.5**
//
// For any Environment_Snapshot whose string fields hold arbitrary characters, including HTML and
// script markup, each rendered value's text content equals the value verbatim and the section
// contains the same elements as the section rendered for a plain-text snapshot.
import type { Anchor, EnvironmentSnapshot } from "@pinpoint/shared";
import { cleanup, render } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, it, expect } from "vitest";

import { LiveRegionProvider } from "@/components/ui-state";
import { EnvironmentSection } from "./environment-section";

const anchor: Anchor = {
  version: 1,
  tagName: "button",
  selector: "#buy",
  stableAttributes: { id: "buy" },
  ariaLabel: null,
  textExcerpt: "Buy",
  relativeX: 0.5,
  relativeY: 0.5,
  viewportWidth: 390,
  viewportHeight: 844,
};

const MARKUP = [
  "<img src=x onerror=alert(1)>",
  "<script>alert(1)</script>",
  "<svg onload=alert(1)></svg>",
  '"><b>bold</b>',
  "<a href='javascript:alert(1)'>x</a>",
  "</dd></dl><div>",
  "&lt;b&gt; &amp; <!-- c -->",
];

/** A 1 to 30 character string: arbitrary characters, or markup with arbitrary noise around it. */
const valueArb: fc.Arbitrary<string> = fc.oneof(
  fc.string({ unit: "grapheme", minLength: 1, maxLength: 30 }).filter((s) => s.length <= 35),
  fc
    .tuple(fc.constantFrom(...MARKUP), fc.string({ maxLength: 4 }))
    .map(([m, s]) => `${m}${s}`)
    .filter((s) => s.length <= 35),
);

const stringFields = [
  "browserName",
  "browserVersion",
  "osName",
  "osVersion",
  "userAgent",
  "language",
  "timeZone",
] as const;

const envArb: fc.Arbitrary<EnvironmentSnapshot> = fc
  .tuple(valueArb, valueArb, valueArb, valueArb, valueArb, valueArb, valueArb)
  .map(
    (v): EnvironmentSnapshot => ({
      version: 1,
      browserName: v[0],
      browserVersion: v[1],
      osName: v[2],
      osVersion: v[3],
      userAgent: v[4],
      language: v[5],
      timeZone: v[6],
      viewportWidth: 1280,
      viewportHeight: 720,
      screenWidth: 1920,
      screenHeight: 1080,
      devicePixelRatio: 2,
      scrollX: 0,
      scrollY: 10,
      colorScheme: "dark",
      touchSupport: true,
    }),
  );

function renderSection(environment: EnvironmentSnapshot) {
  return render(
    <LiveRegionProvider>
      <EnvironmentSection
        environment={environment}
        canonicalUrl="https://site.test/p"
        anchor={anchor}
      />
    </LiveRegionProvider>,
  );
}

/** Tag names of every element in document order. */
function structure(root: HTMLElement): string[] {
  return Array.from(root.querySelectorAll("*")).map((el) => el.tagName);
}

afterEach(cleanup);

describe("Property 5: Environment values render as literal text", () => {
  it("shows each string value verbatim without creating elements", () => {
    const plain = renderSection({
      ...(Object.fromEntries(stringFields.map((f) => [f, "x"])) as Record<string, string>),
      version: 1,
      viewportWidth: 1280,
      viewportHeight: 720,
      screenWidth: 1920,
      screenHeight: 1080,
      devicePixelRatio: 2,
      scrollX: 0,
      scrollY: 10,
      colorScheme: "dark",
      touchSupport: true,
    } as EnvironmentSnapshot);
    const expectedStructure = structure(plain.container);
    cleanup();

    fc.assert(
      fc.property(envArb, (env) => {
        const { container, unmount } = renderSection(env);
        try {
          const values = Array.from(container.querySelectorAll("dd")).map((d) => d.textContent);
          // Rows 0 to 3 are Browser, Browser version, OS and OS version; userAgent is not a row.
          expect(values.slice(0, 4)).toEqual([
            env.browserName,
            env.browserVersion,
            env.osName,
            env.osVersion,
          ]);
          expect(values).toContain(env.language);
          expect(values).toContain(env.timeZone);
          expect(structure(container)).toEqual(expectedStructure);
        } finally {
          unmount();
        }
      }),
      { numRuns: 100 },
    );
  });
});
