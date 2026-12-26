// Anchor_Generator: records a selected host element as an Anchor with several identifying clues
// (Req 13). Pure apart from DOM reads; the only globals used come from `ownerDocument.defaultView`.
//
// Character counts ("first 120 characters", "at most 200 characters", the 1,024-character selector
// cap) are Unicode code points, matching how Zod 4 counts string lengths in the Anchor schema, so a
// surrogate pair is never split.
import {
  collapseWhitespace,
  parseAnchor,
  printAnchor,
  type Anchor,
  type AnchorError,
  type Result,
  type StableAttributes,
} from "@pinpoint/shared";

/** Longest `textExcerpt` and `ariaLabel` kept, in characters (Req 13.4, 13.7). */
export const MAX_EXCERPT_CHARS = 120;
/** Longest stable attribute value recorded, in characters (Req 13.2). */
export const MAX_STABLE_ATTRIBUTE_CHARS = 200;
/** Longest selector produced, in characters (Req 13.3). */
export const MAX_SELECTOR_CHARS = 1024;
/** Viewport bounds of the Anchor schema (Req 14.2). */
const MAX_VIEWPORT = 100_000;

/** Predicate for elements the generator must ignore, such as the Pinpoint_UI_Root. */
export type IsExcluded = (node: Element) => boolean;

export type SelectorErrorReason =
  /** The selected element is excluded (inside the Pinpoint_UI_Root). */
  | "excluded"
  /** No candidate selector matched exactly the selected element. */
  | "not_unique"
  /** Every unique selector found was longer than 1,024 characters. */
  | "too_long";

export interface SelectorError {
  readonly type: "SelectorError";
  readonly reason: SelectorErrorReason;
}

/** The assembled Anchor failed `parseAnchor(printAnchor(anchor))` (Req 13.8). */
export interface AnchorValidationError {
  readonly type: "AnchorValidationError";
  readonly error: AnchorError;
}

export type AnchorGenerationError = SelectorError | AnchorValidationError;

export interface GenerateAnchorOptions {
  /** Elements for which this returns true never count as selector matches. Default: none. */
  readonly isExcluded?: IsExcluded;
}

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Rect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

const notExcluded: IsExcluded = () => false;

function codePointLength(s: string): number {
  let n = 0;
  for (const _ of s) n++;
  return n;
}

function firstCodePoints(s: string, max: number): string {
  if (s.length <= max) return s;
  let out = "";
  let n = 0;
  for (const ch of s) {
    if (n === max) break;
    out += ch;
    n++;
  }
  return out;
}

/** Collapse whitespace, trim, keep the first 120 characters; null when empty. */
function collapseTrimCut(value: string): string | null {
  const result = firstCodePoints(collapseWhitespace(value).trim(), MAX_EXCERPT_CHARS);
  return result === "" ? null : result;
}

// ---------------------------------------------------------------------------------------------
// CSS.escape

/**
 * `CSS.escape` as specified in CSSOM section 2.1.1, for environments without it (jsdom).
 * https://drafts.csswg.org/cssom/#serialize-an-identifier
 */
export function cssEscapeFallback(value: string): string {
  let out = "";
  const first = value.charCodeAt(0);
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    const isDigit = code >= 0x30 && code <= 0x39;
    if (code === 0) out += "\ufffd";
    else if (
      (code >= 0x01 && code <= 0x1f) ||
      code === 0x7f ||
      (i === 0 && isDigit) ||
      (i === 1 && isDigit && first === 0x2d)
    )
      out += `\\${code.toString(16)} `;
    else if (i === 0 && value.length === 1 && code === 0x2d) out += `\\${value.charAt(i)}`;
    else if (
      code >= 0x80 ||
      code === 0x2d ||
      code === 0x5f ||
      isDigit ||
      (code >= 0x41 && code <= 0x5a) ||
      (code >= 0x61 && code <= 0x7a)
    )
      out += value.charAt(i);
    else out += `\\${value.charAt(i)}`;
  }
  return out;
}

type CssEscape = (value: string) => string;

/** The window's `CSS.escape` when present, else the specification fallback. */
export function cssEscapeFor(view: Window | null | undefined): CssEscape {
  const css = (view as (Window & { CSS?: { escape?: unknown } }) | null | undefined)?.CSS;
  const escape = css?.escape;
  if (typeof escape === "function") return (value) => (escape as CssEscape).call(css, value);
  return cssEscapeFallback;
}

// ---------------------------------------------------------------------------------------------
// Text excerpt and label

/**
 * The element's rendered text: `innerText` where the element supports it, else `textContent`
 * (jsdom has no `innerText`).
 */
export function readVisibleText(node: Element): string {
  const inner = (node as Partial<HTMLElement>).innerText;
  if (typeof inner === "string") return inner;
  return node.textContent ?? "";
}

const FORM_CONTROL_TAGS = new Set(["input", "textarea", "select"]);

function isHtmlElement(node: Element): boolean {
  return node.namespaceURI === "http://www.w3.org/1999/xhtml";
}

/**
 * Whether the element is editable through `contenteditable`, including by inheritance.
 * Uses `isContentEditable` when implemented, else reads the attribute up the ancestor chain.
 */
export function isContentEditableElement(node: Element): boolean {
  const native = (node as Partial<HTMLElement>).isContentEditable;
  if (typeof native === "boolean") return native;
  for (let cur: Element | null = node; cur; cur = cur.parentElement) {
    const value = cur.getAttribute("contenteditable");
    if (value === null) continue;
    const v = value.toLowerCase();
    if (v === "" || v === "true" || v === "plaintext-only") return true;
    if (v === "false") return false;
    // An invalid value inherits from the parent.
  }
  return false;
}

/** Whether the element is a form control or editable, so its text must never be recorded. */
export function isValueBearing(node: Element): boolean {
  if (isHtmlElement(node) && FORM_CONTROL_TAGS.has(node.localName)) return true;
  return isContentEditableElement(node);
}

/**
 * `textExcerpt` rule (Req 13.4, 13.5): null for `input`, `textarea`, `select` and contenteditable
 * elements; else the visible text with whitespace collapsed and trimmed, cut to 120 characters,
 * and null when empty. The Anchor_Resolver uses the same function.
 */
export function computeTextExcerpt(node: Element): string | null {
  if (isValueBearing(node)) return null;
  return collapseTrimCut(readVisibleText(node));
}

/** `ariaLabel` rule (Req 13.7): the `aria-label` attribute collapsed, trimmed and cut; null if empty. */
export function computeAriaLabel(node: Element): string | null {
  const value = node.getAttribute("aria-label");
  return value === null ? null : collapseTrimCut(value);
}

// ---------------------------------------------------------------------------------------------
// Click position

function relativeAxis(click: number, origin: number, size: number): number {
  if (!(size > 0) || !Number.isFinite(size)) return 0.5;
  const ratio = (click - origin) / size;
  if (Number.isNaN(ratio)) return 0.5;
  const clamped = Math.min(1, Math.max(0, ratio));
  return Math.round(clamped * 10000) / 10000;
}

/**
 * Relative click position inside a rectangle (Req 13.6): `(click - origin) / size` clamped to
 * [0, 1] and rounded to 4 decimal places; 0.5 on an axis whose size is 0.
 */
export function computeRelative(
  click: Point,
  rect: Rect,
): { relativeX: number; relativeY: number } {
  return {
    relativeX: relativeAxis(click.x, rect.left, rect.width),
    relativeY: relativeAxis(click.y, rect.top, rect.height),
  };
}

// ---------------------------------------------------------------------------------------------
// Stable attributes and selector

const GENERATED_ID = /\d{4,}|^:/;

/** IDs that look generated by a framework or build step (Req 13.2). */
export function isGeneratedLookingId(id: string): boolean {
  return GENERATED_ID.test(id);
}

function matches(doc: Document, selector: string, isExcluded: IsExcluded): Element[] {
  let found: NodeListOf<Element>;
  try {
    found = doc.querySelectorAll(selector);
  } catch {
    return [];
  }
  return Array.from(found).filter((e) => !isExcluded(e));
}

function matchesOnly(
  doc: Document,
  selector: string,
  target: Element,
  isExcluded: IsExcluded,
): boolean {
  const found = matches(doc, selector, isExcluded);
  return found.length === 1 && found[0] === target;
}

/**
 * `stableAttributes` (Req 13.2): `data-review-id` and `data-testid` when non-empty and at most 200
 * characters; `id` when at most 200 characters, not generated-looking and unique in the document
 * outside excluded elements.
 */
export function computeStableAttributes(
  node: Element,
  options: GenerateAnchorOptions = {},
): StableAttributes {
  const isExcluded = options.isExcluded ?? notExcluded;
  const doc = node.ownerDocument;
  const escape = cssEscapeFor(doc.defaultView);
  const result: StableAttributes = {};
  for (const key of ["data-review-id", "data-testid"] as const) {
    const value = node.getAttribute(key);
    if (value && codePointLength(value) <= MAX_STABLE_ATTRIBUTE_CHARS) result[key] = value;
  }
  const id = node.getAttribute("id");
  if (
    id &&
    codePointLength(id) <= MAX_STABLE_ATTRIBUTE_CHARS &&
    !isGeneratedLookingId(id) &&
    matches(doc, `[id="${escape(id)}"]`, isExcluded).length === 1
  )
    result.id = id;
  return result;
}

/** Selectors that pin `node` by a stable attribute or ID, prefixed with its type selector. */
function attributeCandidates(node: Element, escape: CssEscape): string[] {
  const type = escape(node.localName);
  const out: string[] = [];
  for (const key of ["data-review-id", "data-testid"] as const) {
    const value = node.getAttribute(key);
    if (value) out.push(`${type}[${key}="${escape(value)}"]`);
  }
  const id = node.getAttribute("id");
  if (id && !isGeneratedLookingId(id)) {
    const escaped = escape(id);
    // `#id` when no escaping is needed; otherwise the attribute form, which every selector
    // engine (including jsdom's) reads hex escapes in correctly.
    out.push(escaped.includes("\\") ? `${type}[id="${escaped}"]` : `${type}#${escaped}`);
  }
  return out;
}

/** The first attribute candidate that matches exactly `node`, if any. */
function uniqueAttributeSelector(
  node: Element,
  doc: Document,
  escape: CssEscape,
  isExcluded: IsExcluded,
): string | null {
  for (const candidate of attributeCandidates(node, escape)) {
    if (matchesOnly(doc, candidate, node, isExcluded)) return candidate;
  }
  return null;
}

/** Type selector, plus `:nth-of-type(n)` when a sibling shares the element's type. */
function pathStep(node: Element, escape: CssEscape): string {
  const type = escape(node.localName);
  const parent = node.parentElement;
  if (!parent) return type;
  const sameType = Array.from(parent.children).filter(
    (s) => s.localName === node.localName && s.namespaceURI === node.namespaceURI,
  );
  if (sameType.length === 1) return type;
  return `${type}:nth-of-type(${sameType.indexOf(node) + 1})`;
}

/**
 * A CSS selector of at most 1,024 characters that matches exactly `node` among non-excluded
 * elements (Req 13.3). Tries the stable-attribute candidates first, then a child-combinator chain
 * of `nth-of-type` steps walking up from the element, rooted early at an ancestor with a unique
 * stable attribute or ID. Returns a `SelectorError` when no such selector exists (Req 13.9).
 */
export function buildUniqueSelector(
  node: Element,
  options: GenerateAnchorOptions = {},
): Result<string, SelectorError> {
  const isExcluded = options.isExcluded ?? notExcluded;
  const fail = (reason: SelectorErrorReason): Result<string, SelectorError> => ({
    ok: false,
    error: { type: "SelectorError", reason },
  });
  if (isExcluded(node)) return fail("excluded");
  const doc = node.ownerDocument;
  const escape = cssEscapeFor(doc.defaultView);
  const fits = (s: string): boolean => codePointLength(s) <= MAX_SELECTOR_CHARS;
  let tooLong = false;

  for (const candidate of attributeCandidates(node, escape)) {
    if (!matchesOnly(doc, candidate, node, isExcluded)) continue;
    if (fits(candidate)) return { ok: true, value: candidate };
    tooLong = true;
  }

  let chain = pathStep(node, escape);
  for (let cur: Element = node; ;) {
    if (!fits(chain)) return fail("too_long");
    if (matchesOnly(doc, chain, node, isExcluded)) return { ok: true, value: chain };
    const parent = cur.parentElement;
    if (!parent) break;
    const root = uniqueAttributeSelector(parent, doc, escape, isExcluded);
    if (root !== null) {
      const rooted = `${root} > ${chain}`;
      if (matchesOnly(doc, rooted, node, isExcluded)) {
        if (fits(rooted)) return { ok: true, value: rooted };
        tooLong = true;
      }
    }
    chain = `${pathStep(parent, escape)} > ${chain}`;
    cur = parent;
  }
  return fail(tooLong ? "too_long" : "not_unique");
}

// ---------------------------------------------------------------------------------------------
// Anchor

function viewportSize(value: number | undefined): number {
  const n = Math.round(value ?? 0);
  if (!Number.isFinite(n)) return 1;
  return Math.min(MAX_VIEWPORT, Math.max(1, n));
}

/**
 * Builds the Anchor for a selected element and click position in viewport coordinates (Req 13.1).
 * Returns an error and no Anchor when no unique selector exists (Req 13.9) or when the Anchor
 * fails `parseAnchor(printAnchor(anchor))`, which also enforces the 4 KB cap (Req 13.8).
 */
export function generateAnchor(
  node: Element,
  clickX: number,
  clickY: number,
  options: GenerateAnchorOptions = {},
): Result<Anchor, AnchorGenerationError> {
  const selector = buildUniqueSelector(node, options);
  if (!selector.ok) return selector;
  const view = node.ownerDocument.defaultView;
  const rect = node.getBoundingClientRect();
  const anchor: Anchor = {
    version: 1,
    tagName: node.tagName.toLowerCase(),
    selector: selector.value,
    stableAttributes: computeStableAttributes(node, options),
    ariaLabel: computeAriaLabel(node),
    textExcerpt: computeTextExcerpt(node),
    ...computeRelative({ x: clickX, y: clickY }, rect),
    viewportWidth: viewportSize(view?.innerWidth),
    viewportHeight: viewportSize(view?.innerHeight),
  };
  const checked = parseAnchor(printAnchor(anchor));
  if (!checked.ok)
    return { ok: false, error: { type: "AnchorValidationError", error: checked.error } };
  return { ok: true, value: checked.value };
}
