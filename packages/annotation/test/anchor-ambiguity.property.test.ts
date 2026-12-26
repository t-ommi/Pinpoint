// Feature: pinpoint-mvp, Property 28: Ambiguity yields unlocated
// **Validates: Requirements 15.4, 15.8**
import { STABLE_ATTRIBUTE_KEYS, type Anchor } from "@pinpoint/shared";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { computeAriaLabel, computeTextExcerpt, generateAnchor } from "../src/anchor-generator";
import { isUnlocated, resolveAnchor } from "../src/anchor-resolver";
import { domTreeArb, mountDomTree } from "./arbitraries/dom";

function count(doc: Document, selector: string): number {
  try {
    return doc.querySelectorAll(selector).length;
  } catch {
    return 0;
  }
}

/**
 * Independent per-step match counts for an Anchor: each recorded stable attribute (compared with
 * `getAttribute`, not a selector), the stored selector, and the tag-name fallback.
 */
function stepCounts(anchor: Anchor, doc: Document): number[] {
  const all = Array.from(doc.getElementsByTagName("*"));
  const counts: number[] = [];
  for (const key of STABLE_ATTRIBUTE_KEYS) {
    const value = anchor.stableAttributes[key];
    if (value === undefined) continue;
    counts.push(all.filter((e) => e.getAttribute(key) === value).length);
  }
  counts.push(count(doc, anchor.selector));
  const { ariaLabel, textExcerpt } = anchor;
  if (ariaLabel !== null || textExcerpt !== null) {
    counts.push(
      all.filter(
        (e) =>
          e.tagName.toLowerCase() === anchor.tagName.toLowerCase() &&
          ((ariaLabel !== null && computeAriaLabel(e) === ariaLabel) ||
            (textExcerpt !== null && computeTextExcerpt(e) === textExcerpt)),
      ).length,
    );
  }
  return counts;
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("Property 28: Ambiguity yields unlocated", () => {
  it("returns unlocated when every resolver step matches two or more elements", () => {
    fc.assert(
      fc.property(domTreeArb, fc.nat(), fc.integer({ min: 2, max: 3 }), (tree, pick, copies) => {
        // Mount the tree inside a single plain wrapper, so the generated selector (rooted at
        // most at `body > div`) also matches every later copy of the wrapper.
        const elements = mountDomTree(document, tree);
        const wrapper = document.createElement("div");
        wrapper.append(...Array.from(document.body.childNodes));
        document.body.appendChild(wrapper);

        const target = elements[pick % elements.length]!;
        const generated = generateAnchor(target, 0, 0);
        fc.pre(generated.ok);
        if (!generated.ok) return;
        const anchor = generated.value;

        // Duplicate the whole subtree: the target now has identical twins.
        for (let i = 1; i < copies; i++) document.body.appendChild(wrapper.cloneNode(true));

        // The document satisfies the premise: every step has at least two matches.
        for (const n of stepCounts(anchor, document)) expect(n).toBeGreaterThanOrEqual(2);

        expect(isUnlocated(resolveAnchor(anchor, document))).toBe(true);
      }),
      { numRuns: 200 },
    );
  });
});
