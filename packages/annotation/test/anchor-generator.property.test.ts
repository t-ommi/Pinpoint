// Feature: pinpoint-mvp, Property 21: Generated Anchors are valid and their selector is unique
// **Validates: Requirements 13.1, 13.2, 13.3, 13.8**
import { parseAnchor, printAnchor } from "@pinpoint/shared";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { generateAnchor } from "../src/anchor-generator";
import { domTreeArb, mountDomTree } from "./arbitraries/dom";

const GENERATED_ID = /\d{4,}|^:/;
const ALLOWED_KEYS = ["data-review-id", "data-testid", "id"];

function codePoints(s: string): number {
  return Array.from(s).length;
}

/** Independent model of Req 13.2, counting IDs without the selector engine. */
function expectedStableAttributes(node: Element): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of ["data-review-id", "data-testid"]) {
    const value = node.getAttribute(key);
    if (value && codePoints(value) <= 200) out[key] = value;
  }
  const id = node.getAttribute("id");
  if (id && codePoints(id) <= 200 && !GENERATED_ID.test(id)) {
    const owners = Array.from(node.ownerDocument.getElementsByTagName("*")).filter(
      (e) => e.getAttribute("id") === id,
    );
    if (owners.length === 1) out.id = id;
  }
  return out;
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("Property 21: Generated Anchors are valid and their selector is unique", () => {
  it("produces a schema-valid Anchor whose selector matches exactly the selected element", () => {
    fc.assert(
      fc.property(
        domTreeArb,
        fc.nat(),
        fc.double({ min: -50, max: 2000, noNaN: true }),
        fc.double({ min: -50, max: 2000, noNaN: true }),
        (tree, pick, clickX, clickY) => {
          const elements = mountDomTree(document, tree);
          const node = elements[pick % elements.length]!;
          const result = generateAnchor(node, clickX, clickY);
          if (!result.ok) {
            // Only selector failures are acceptable; an assembled Anchor must always validate.
            expect(result.error.type).toBe("SelectorError");
            return;
          }
          const anchor = result.value;

          // Req 13.1
          expect(anchor.version).toBe(1);
          expect(anchor.tagName).toBe(node.tagName.toLowerCase());

          // Req 13.2
          for (const [key, value] of Object.entries(anchor.stableAttributes)) {
            expect(ALLOWED_KEYS).toContain(key);
            expect(value).toBe(node.getAttribute(key));
            expect(codePoints(value!)).toBeLessThanOrEqual(200);
          }
          expect(anchor.stableAttributes).toEqual(expectedStableAttributes(node));

          // Req 13.3
          expect(codePoints(anchor.selector)).toBeLessThanOrEqual(1024);
          const found = Array.from(document.querySelectorAll(anchor.selector));
          expect(found).toHaveLength(1);
          expect(found[0]).toBe(node);

          // Req 13.8
          const printed = printAnchor(anchor);
          expect(new TextEncoder().encode(printed).length).toBeLessThanOrEqual(4096);
          const parsed = parseAnchor(printed);
          expect(parsed.ok).toBe(true);
          if (parsed.ok) expect(parsed.value).toEqual(anchor);
        },
      ),
      { numRuns: 200 },
    );
  });
});
