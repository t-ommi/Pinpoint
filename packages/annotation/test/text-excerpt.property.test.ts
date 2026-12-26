// Feature: pinpoint-mvp, Property 22: Text excerpt and label rules
// **Validates: Requirements 13.4, 13.5, 13.7**
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { computeAriaLabel, computeTextExcerpt, generateAnchor } from "../src/anchor-generator";

const MAX = 120;

/** Independent model: collapse runs of whitespace, trim, keep the first 120 code points. */
function model(value: string): string | null {
  const collapsed = value.replace(/\s+/g, " ").trim();
  const cut = Array.from(collapsed).slice(0, MAX).join("");
  return cut === "" ? null : cut;
}

/** True when the string has an unpaired UTF-16 surrogate. */
function hasLoneSurrogate(s: string): boolean {
  return /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(s);
}

/**
 * Checks the shape every non-null result must have. Trimming happens before the 120 cut (Req 13.4),
 * so a cut result may end in the single space that a whitespace run collapsed to.
 */
function expectWellFormed(result: string, source: string): void {
  expect(result).toBe(result.trimStart());
  if (result !== result.trimEnd()) expect(Array.from(result).length).toBe(MAX);
  expect(result).not.toMatch(/\s{2,}|[^\S ]/);
  expect(Array.from(result).length).toBeLessThanOrEqual(MAX);
  expect(hasLoneSurrogate(result)).toBe(false);
  expect(source.replace(/\s+/g, " ").trim().startsWith(result)).toBe(true);
}

const pieceArb = fc.oneof(
  fc.constantFrom(" ", "  ", "\n", "\t", "\r\n", "\u00a0", "\u2003", "\u3000", "\f"),
  fc.constantFrom("a", "Z", "9", "é", "中", "<b>", "&amp;"),
  // Astral code points are surrogate pairs in UTF-16.
  fc.constantFrom("😀", "𝒜", "🇳🇴", "👍🏽"),
  fc.string({ unit: "grapheme", maxLength: 8 }),
);

/** Text built from pieces; often longer than 120 code points to exercise the cut. */
const textArb = fc.oneof(
  fc.array(pieceArb, { maxLength: 20 }).map((p) => p.join("")),
  fc.array(pieceArb, { minLength: 60, maxLength: 200 }).map((p) => p.join("")),
);

const plainTagArb = fc.constantFrom("div", "span", "p", "button", "a", "h1", "li", "x-card");
const formTagArb = fc.constantFrom("input", "textarea", "select");

afterEach(() => {
  document.body.replaceChildren();
});

describe("Property 22: Text excerpt and label rules", () => {
  it("textExcerpt is the collapsed, trimmed, 120-code-point text of non-editable elements", () => {
    fc.assert(
      fc.property(plainTagArb, textArb, fc.boolean(), (tag, text, split) => {
        const el = document.createElement(tag);
        if (split) {
          // Text spread over nested children still counts as the element's text.
          const half = Math.floor(text.length / 2);
          const inner = document.createElement("span");
          inner.textContent = text.slice(half);
          el.append(text.slice(0, half), inner);
        } else {
          el.textContent = text;
        }
        document.body.append(el);
        const result = computeTextExcerpt(el);
        expect(result).toBe(model(text));
        if (result !== null) expectWellFormed(result, text);
      }),
      { numRuns: 300 },
    );
  });

  it("textExcerpt is null for form controls and contenteditable elements", () => {
    fc.assert(
      fc.property(
        fc.oneof(
          formTagArb.map((tag) => ({ tag, editable: null as string | null, inherit: false })),
          fc.record({
            tag: plainTagArb,
            editable: fc.constantFrom("", "true", "plaintext-only", "TRUE"),
            inherit: fc.boolean(),
          }),
        ),
        textArb,
        ({ tag, editable, inherit }, text) => {
          const el = document.createElement(tag);
          if (tag === "select") {
            const option = document.createElement("option");
            option.textContent = text;
            el.append(option);
          } else if (tag !== "input") {
            el.textContent = text;
          }
          if (editable !== null) {
            if (inherit) {
              const parent = document.createElement("div");
              parent.setAttribute("contenteditable", editable);
              parent.append(el);
              document.body.append(parent);
            } else {
              el.setAttribute("contenteditable", editable);
              document.body.append(el);
            }
          } else {
            document.body.append(el);
          }
          expect(computeTextExcerpt(el)).toBeNull();
        },
      ),
      { numRuns: 200 },
    );
  });

  it("ariaLabel follows the same collapse, trim and cut rule, null when absent or empty", () => {
    fc.assert(
      fc.property(
        fc.oneof(plainTagArb, formTagArb),
        fc.option(textArb, { nil: null }),
        (tag, label) => {
          const el = document.createElement(tag);
          if (label !== null) el.setAttribute("aria-label", label);
          document.body.append(el);
          const result = computeAriaLabel(el);
          expect(result).toBe(label === null ? null : model(label));
          if (result !== null) expectWellFormed(result, label!);
        },
      ),
      { numRuns: 300 },
    );
  });

  it("no form element's current value appears in any Anchor field", () => {
    fc.assert(
      fc.property(
        formTagArb,
        fc.stringMatching(/^[a-z0-9]{6,20}$/),
        fc.option(fc.constantFrom("Email", "Search", "  Choose  one "), { nil: null }),
        (tag, secret, label) => {
          const value = `secret-${secret}`;
          const el = document.createElement(tag) as
            HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
          if (label !== null) el.setAttribute("aria-label", label);
          if (el instanceof HTMLSelectElement) {
            const option = document.createElement("option");
            option.value = value;
            option.textContent = value;
            el.append(option);
          }
          document.body.append(el);
          el.value = value;
          expect(el.value).toBe(value);

          const result = generateAnchor(el, 5, 5);
          expect(result.ok).toBe(true);
          if (!result.ok) return;
          expect(result.value.textExcerpt).toBeNull();
          expect(result.value.ariaLabel).toBe(label === null ? null : model(label));
          expect(JSON.stringify(result.value)).not.toContain(value);
        },
      ),
      { numRuns: 100 },
    );
  });
});
