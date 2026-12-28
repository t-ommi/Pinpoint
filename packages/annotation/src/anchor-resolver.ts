// Anchor_Resolver: finds the host element an Anchor was recorded from, or reports it unlocated
// (Req 15.1 to 15.8). Each step returns an element only when exactly one element matches; the
// resolver never ranks, scores or picks among several candidates.
import { STABLE_ATTRIBUTE_KEYS, type Anchor } from "@pinpoint/shared";
import {
  computeAriaLabel,
  computeTextExcerpt,
  cssEscapeFor,
  type IsExcluded,
} from "./anchor-generator";

/** No resolver step matched exactly one element (Req 15.5). */
export interface Unlocated {
  readonly type: "Unlocated";
}

export const UNLOCATED: Unlocated = Object.freeze({ type: "Unlocated" });

export type ResolveResult = Element | Unlocated;

export function isUnlocated(result: ResolveResult): result is Unlocated {
  // Checked structurally: `instanceof Element` fails across windows, and some elements have a
  // `type` property of their own.
  return !("nodeType" in result);
}

const notExcluded: IsExcluded = () => false;

/** `querySelectorAll(selector)` minus excluded elements; `[]` for an invalid selector (Req 15.3). */
function candidates(doc: Document, selector: string, isExcluded: IsExcluded): Element[] {
  let found: NodeListOf<Element>;
  try {
    found = doc.querySelectorAll(selector);
  } catch {
    return [];
  }
  return Array.from(found).filter((e) => !isExcluded(e));
}

/**
 * Non-excluded elements whose tag name equals `tagName`, case-insensitively. Compared directly
 * rather than through a type selector, because type selectors match non-HTML elements (such as
 * SVG `foreignObject`) case-sensitively.
 */
function sameTag(doc: Document, tagName: string, isExcluded: IsExcluded): Element[] {
  const wanted = tagName.toLowerCase();
  return Array.from(doc.getElementsByTagName("*")).filter(
    (e) => e.tagName.toLowerCase() === wanted && !isExcluded(e),
  );
}

/**
 * Resolves an Anchor against a document:
 * 1. each recorded stable attribute, in the order `data-review-id`, `data-testid`, `id`, returning
 *    the element when exactly one has that value (Req 15.1);
 * 2. the stored selector, when it matches exactly one element whose tag name and computed text
 *    excerpt equal the stored values; an invalid selector counts as no match (Req 15.2, 15.3);
 * 3. elements with the stored tag name, when exactly one has an accessible label equal to the
 *    non-null stored `ariaLabel` or an excerpt equal to the non-null stored `textExcerpt`; skipped
 *    when both are null (Req 15.4).
 * Otherwise returns `UNLOCATED` (Req 15.5). Elements for which `isExcluded` returns true (the
 * Pinpoint_UI_Root) never count as matches in any step (Req 15.6).
 */
export function resolveAnchor(
  anchor: Anchor,
  doc: Document,
  isExcluded: IsExcluded = notExcluded,
): ResolveResult {
  const escape = cssEscapeFor(doc.defaultView);

  for (const key of STABLE_ATTRIBUTE_KEYS) {
    const value = anchor.stableAttributes[key];
    if (value === undefined) continue;
    const found = candidates(doc, `[${key}="${escape(value)}"]`, isExcluded);
    if (found.length === 1) return found[0]!;
  }

  const bySelector = candidates(doc, anchor.selector, isExcluded);
  if (bySelector.length === 1) {
    const only = bySelector[0]!;
    if (
      only.tagName.toLowerCase() === anchor.tagName.toLowerCase() &&
      computeTextExcerpt(only) === anchor.textExcerpt
    )
      return only;
  }

  const { ariaLabel, textExcerpt } = anchor;
  if (ariaLabel !== null || textExcerpt !== null) {
    const found = sameTag(doc, anchor.tagName, isExcluded).filter(
      (e) =>
        (ariaLabel !== null && computeAriaLabel(e) === ariaLabel) ||
        (textExcerpt !== null && computeTextExcerpt(e) === textExcerpt),
    );
    if (found.length === 1) return found[0]!;
  }

  return UNLOCATED;
}

/**
 * The Reference element fallback for an Area whose Reference_Anchor is unlocated but whose
 * Content_Anchors resolve (annotation-tools Req 19.4). A Broad_Anchor such as `main` stores a
 * text excerpt that changes whenever its content is reordered, so `resolveAnchor` misses it
 * exactly when the Content_Anchors are needed. This returns the single non-excluded element
 * that the stored selector matches when its tag name equals the stored one and it contains
 * every element in `contents` (the resolved Content_Anchor elements, which are its descendants
 * by construction). Otherwise `UNLOCATED`. Without `contents` nothing corroborates the match,
 * so it returns `UNLOCATED`.
 */
export function resolveReferenceByContent(
  anchor: Anchor,
  contents: readonly Element[],
  doc: Document,
  isExcluded: IsExcluded = notExcluded,
): ResolveResult {
  if (contents.length === 0) return UNLOCATED;
  const bySelector = candidates(doc, anchor.selector, isExcluded);
  if (bySelector.length !== 1) return UNLOCATED;
  const only = bySelector[0]!;
  if (only.tagName.toLowerCase() !== anchor.tagName.toLowerCase()) return UNLOCATED;
  return contents.every((c) => c !== only && only.contains(c)) ? only : UNLOCATED;
}
