// Feature: pinpoint-mvp, Property 29: The resolver never guesses
// **Validates: Requirements 15.2, 15.3, 15.5**
import { STABLE_ATTRIBUTE_KEYS, type Anchor, type StableAttributes } from "@pinpoint/shared";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { computeAriaLabel, computeTextExcerpt, generateAnchor } from "../src/anchor-generator";
import { isUnlocated, resolveAnchor } from "../src/anchor-resolver";
import { domTreeArb, mountDomTree } from "./arbitraries/dom";

afterEach(() => {
  document.body.replaceChildren();
});

function selectorMatches(doc: Document, selector: string): Element[] {
  try {
    return Array.from(doc.querySelectorAll(selector));
  } catch {
    return [];
  }
}

/**
 * Independent oracle: the single match of each resolver step, or null when the step does not
 * match exactly one element. Stable attributes are compared with `getAttribute`, not a selector.
 */
function uniqueStepMatches(anchor: Anchor, doc: Document): (Element | null)[] {
  const all = Array.from(doc.getElementsByTagName("*"));
  const single = (found: Element[]): Element | null => (found.length === 1 ? found[0]! : null);
  const steps: (Element | null)[] = [];

  for (const key of STABLE_ATTRIBUTE_KEYS) {
    const value = anchor.stableAttributes[key];
    if (value === undefined) continue;
    steps.push(single(all.filter((e) => e.getAttribute(key) === value)));
  }

  const bySelector = single(selectorMatches(doc, anchor.selector));
  steps.push(
    bySelector &&
      bySelector.tagName.toLowerCase() === anchor.tagName.toLowerCase() &&
      computeTextExcerpt(bySelector) === anchor.textExcerpt
      ? bySelector
      : null,
  );

  const { ariaLabel, textExcerpt } = anchor;
  if (ariaLabel !== null || textExcerpt !== null) {
    steps.push(
      single(
        all.filter(
          (e) =>
            e.tagName.toLowerCase() === anchor.tagName.toLowerCase() &&
            ((ariaLabel !== null && computeAriaLabel(e) === ariaLabel) ||
              (textExcerpt !== null && computeTextExcerpt(e) === textExcerpt)),
        ),
      ),
    );
  }
  return steps;
}

const INVALID_SELECTORS = ["div[", ">>", "#", ":nope(", "[[x]]", "a,,b", "\\"];

/** How a generated Anchor is mutated before resolving. */
const mutationArb = fc.record({
  dropStable: fc.boolean(),
  tagName: fc.option(fc.constantFrom("div", "span", "button", "article", "LI", "x-card"), {
    nil: undefined,
  }),
  selector: fc.option(
    fc.oneof(
      fc.constantFrom(...INVALID_SELECTORS),
      fc.constantFrom("div", "body > div", "span", "li", "[data-testid]", "*"),
    ),
    { nil: undefined },
  ),
  textExcerpt: fc.option(fc.constantFrom(null, "Save", "Buy now", "x", "zz-not-present"), {
    nil: undefined,
  }),
  ariaLabel: fc.option(fc.constantFrom(null, "Save", "x", "zz-not-present"), { nil: undefined }),
});

type Mutation = typeof mutationArb extends fc.Arbitrary<infer T> ? T : never;

function mutate(anchor: Anchor, m: Mutation): Anchor {
  const stableAttributes: StableAttributes = m.dropStable ? {} : anchor.stableAttributes;
  return {
    ...anchor,
    stableAttributes,
    tagName: m.tagName ?? anchor.tagName,
    selector: m.selector ?? anchor.selector,
    textExcerpt: m.textExcerpt === undefined ? anchor.textExcerpt : m.textExcerpt,
    ariaLabel: m.ariaLabel === undefined ? anchor.ariaLabel : m.ariaLabel,
  };
}

describe("Property 29: The resolver never guesses", () => {
  it("returns only the single match of a resolver step, and unlocated when there is none", () => {
    fc.assert(
      fc.property(domTreeArb, fc.nat(), mutationArb, (tree, pick, mutation) => {
        const elements = mountDomTree(document, tree);
        const generated = generateAnchor(elements[pick % elements.length]!, 0, 0);
        fc.pre(generated.ok);
        if (!generated.ok) return;
        const anchor = mutate(generated.value, mutation);

        let result: ReturnType<typeof resolveAnchor> | undefined;
        expect(() => {
          result = resolveAnchor(anchor, document);
        }).not.toThrow();

        const witnesses = uniqueStepMatches(anchor, document).filter(
          (e): e is Element => e !== null,
        );
        if (isUnlocated(result!)) {
          expect(witnesses).toEqual([]);
        } else {
          expect(witnesses).toContain(result);
        }
      }),
      { numRuns: 300 },
    );
  });

  it("returns unlocated for a mutated tag and excerpt with no stable attribute or label", () => {
    fc.assert(
      fc.property(
        domTreeArb,
        fc.nat(),
        fc.constantFrom(...INVALID_SELECTORS, "body > div", "*"),
        (tree, pick, selector) => {
          const elements = mountDomTree(document, tree);
          const generated = generateAnchor(elements[pick % elements.length]!, 0, 0);
          fc.pre(generated.ok);
          if (!generated.ok) return;
          // No element in the generated documents has this tag, so neither the selector step
          // (tag mismatch) nor the tag-name fallback can match.
          const anchor: Anchor = {
            ...generated.value,
            stableAttributes: {},
            tagName: "article",
            selector,
            textExcerpt: "zz-not-present",
            ariaLabel: null,
          };
          expect(isUnlocated(resolveAnchor(anchor, document))).toBe(true);
        },
      ),
      { numRuns: 200 },
    );
  });
});
