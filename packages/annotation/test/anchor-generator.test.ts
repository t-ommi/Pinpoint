import { parseAnchor, printAnchor } from "@pinpoint/shared";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildUniqueSelector,
  computeAriaLabel,
  computeRelative,
  computeStableAttributes,
  computeTextExcerpt,
  cssEscapeFallback,
  generateAnchor,
  readVisibleText,
} from "../src/anchor-generator";
import { createUiRoot, isInsideUiRoot, type UiRoot } from "../src/ui-root";
import { domTreeArb, MAX_DEPTH, MAX_ELEMENTS, mountDomTree } from "./arbitraries/dom";

let root: UiRoot | null = null;

afterEach(() => {
  root?.remove();
  root = null;
  document.body.replaceChildren();
});

/** Replaces the body with parsed fixture markup (test only; production code never parses markup). */
function html(markup: string): void {
  const parsed = new DOMParser().parseFromString(`<body>${markup}</body>`, "text/html");
  document.body.replaceChildren(
    ...Array.from(parsed.body.childNodes).map((n) => document.importNode(n, true)),
  );
}

function q(selector: string): Element {
  const found = document.querySelector(selector);
  if (!found) throw new Error(`missing ${selector}`);
  return found;
}

function selectorOf(node: Element, isExcluded?: (e: Element) => boolean): string {
  const result = buildUniqueSelector(node, { isExcluded });
  if (!result.ok) throw new Error(result.error.reason);
  return result.value;
}

describe("cssEscapeFallback", () => {
  it("follows the CSSOM serialization rules", () => {
    expect(cssEscapeFallback("a b")).toBe("a\\ b");
    expect(cssEscapeFallback("1st")).toBe("\\31 st");
    expect(cssEscapeFallback("-9")).toBe("-\\39 ");
    expect(cssEscapeFallback("-")).toBe("\\-");
    expect(cssEscapeFallback('q"x')).toBe('q\\"x');
    expect(cssEscapeFallback("\0")).toBe("\ufffd");
    expect(cssEscapeFallback("été_-")).toBe("été_-");
  });
});

describe("readVisibleText and computeTextExcerpt", () => {
  it("falls back to textContent when innerText is missing", () => {
    html("<p>Hello <b>world</b></p>");
    expect(readVisibleText(q("p"))).toBe("Hello world");
  });

  it("collapses whitespace, trims, and cuts to 120 characters", () => {
    html("<p>  Buy\n\t now   please </p>");
    expect(computeTextExcerpt(q("p"))).toBe("Buy now please");
    const long = "\u{1F600}".repeat(130);
    q("p").textContent = long;
    const excerpt = computeTextExcerpt(q("p"));
    expect(Array.from(excerpt ?? "")).toHaveLength(120);
    expect(excerpt).toBe("\u{1F600}".repeat(120));
  });

  it("is null for empty text, form controls and contenteditable elements", () => {
    html(
      '<div id="empty"> \n </div><input value="secret"><textarea>secret</textarea>' +
        '<select><option>secret</option></select><div contenteditable="true"><span>secret</span></div>' +
        '<div contenteditable="false">shown</div>',
    );
    expect(computeTextExcerpt(q("#empty"))).toBeNull();
    expect(computeTextExcerpt(q("input"))).toBeNull();
    expect(computeTextExcerpt(q("textarea"))).toBeNull();
    expect(computeTextExcerpt(q("select"))).toBeNull();
    expect(computeTextExcerpt(q("[contenteditable=true]"))).toBeNull();
    expect(computeTextExcerpt(q("[contenteditable=true] span"))).toBeNull();
    expect(computeTextExcerpt(q("[contenteditable=false]"))).toBe("shown");
  });
});

describe("computeAriaLabel", () => {
  it("collapses, trims and cuts the attribute, null when absent or empty", () => {
    html('<button aria-label="  Close \n dialog ">x</button><a aria-label="  ">y</a><i></i>');
    expect(computeAriaLabel(q("button"))).toBe("Close dialog");
    expect(computeAriaLabel(q("a"))).toBeNull();
    expect(computeAriaLabel(q("i"))).toBeNull();
    q("i").setAttribute("aria-label", "x".repeat(300));
    expect(computeAriaLabel(q("i"))).toBe("x".repeat(120));
  });
});

describe("computeRelative", () => {
  it("divides by the rectangle size, clamps, and rounds to 4 decimal places", () => {
    const rect = { left: 10, top: 20, width: 30, height: 40 };
    expect(computeRelative({ x: 20, y: 30 }, rect)).toEqual({ relativeX: 0.3333, relativeY: 0.25 });
    expect(computeRelative({ x: -5, y: 100 }, rect)).toEqual({ relativeX: 0, relativeY: 1 });
  });

  it("uses 0.5 on an axis whose size is 0", () => {
    const r = computeRelative({ x: 7, y: 9 }, { left: 0, top: 0, width: 0, height: 10 });
    expect(r).toEqual({ relativeX: 0.5, relativeY: 0.9 });
  });

  it("never returns -0", () => {
    const r = computeRelative({ x: 10, y: 10 }, { left: 10.00001, top: 10, width: 100, height: 1 });
    expect(Object.is(r.relativeX, -0)).toBe(false);
  });
});

describe("computeStableAttributes", () => {
  it("keeps non-empty data attributes and a unique non-generated id", () => {
    html('<button id="save" data-testid="save-btn" data-review-id="r1">Save</button>');
    expect(computeStableAttributes(q("button"))).toEqual({
      "data-review-id": "r1",
      "data-testid": "save-btn",
      id: "save",
    });
  });

  it("drops empty, too long, duplicated and generated-looking values", () => {
    html(
      `<i id="dup" data-testid=""></i><i id="dup" data-review-id="${"x".repeat(201)}"></i>` +
        '<b id=":r1:"></b><b id="el-12345"></b>',
    );
    const [first, second] = Array.from(document.querySelectorAll("i"));
    expect(computeStableAttributes(first as Element)).toEqual({});
    expect(computeStableAttributes(second as Element)).toEqual({});
    for (const b of Array.from(document.querySelectorAll("b")))
      expect(computeStableAttributes(b)).toEqual({});
  });

  it("ignores excluded copies when checking id uniqueness", () => {
    html('<p id="hero">a</p>');
    root = createUiRoot(document);
    const copy = document.createElement("p");
    copy.id = "hero";
    root.host.appendChild(copy);
    const isExcluded = (e: Element) => isInsideUiRoot(root as UiRoot, e);
    expect(computeStableAttributes(q("p"))).toEqual({});
    expect(computeStableAttributes(q("p"), { isExcluded })).toEqual({ id: "hero" });
  });
});

describe("buildUniqueSelector", () => {
  it("prefers stable attribute candidates in order", () => {
    html('<button data-review-id="a b" data-testid="t" id="i">x</button>');
    expect(selectorOf(q("button"))).toBe('button[data-review-id="a\\ b"]');
  });

  it("falls back to an nth-of-type chain rooted at a unique ancestor", () => {
    html(
      '<ul id="menu"><li>a</li><li><span>b</span></li></ul>' +
        "<ul><li>c</li><li><span>d</span></li></ul>",
    );
    const span = q("#menu li:nth-of-type(2) span");
    const selector = selectorOf(span);
    expect(selector).toBe("ul#menu > li:nth-of-type(2) > span");
    expect(Array.from(document.querySelectorAll(selector))).toEqual([span]);
  });

  it("escapes awkward ids and skips duplicated ones", () => {
    html(
      '<div id="1st">a</div><div id="a b">b</div><div id="ok">c</div><p id="d">x</p><p id="d">y</p>',
    );
    expect(selectorOf(q('[id="1st"]'))).toBe('div[id="\\31 st"]');
    expect(selectorOf(q('[id="a b"]'))).toBe('div[id="a\\ b"]');
    expect(selectorOf(q("#ok"))).toBe("div#ok");
    const second = document.querySelectorAll("p")[1] as Element;
    const selector = selectorOf(second);
    expect(Array.from(document.querySelectorAll(selector))).toEqual([second]);
  });

  it("is unique within duplicated subtrees", () => {
    html("<section><div><a>x</a></div><div><a>x</a></div></section>");
    for (const a of Array.from(document.querySelectorAll("a"))) {
      expect(Array.from(document.querySelectorAll(selectorOf(a)))).toEqual([a]);
    }
  });

  it("returns a SelectorError for excluded elements and over-long selectors", () => {
    root = createUiRoot(document);
    const isExcluded = (e: Element) => isInsideUiRoot(root as UiRoot, e);
    expect(buildUniqueSelector(root.host, { isExcluded })).toEqual({
      ok: false,
      error: { type: "SelectorError", reason: "excluded" },
    });
    let parent: Element = document.body;
    for (let i = 0; i < 120; i++) {
      parent.appendChild(document.createElement("section"));
      parent = parent.appendChild(document.createElement("section"));
    }
    expect(buildUniqueSelector(parent)).toEqual({
      ok: false,
      error: { type: "SelectorError", reason: "too_long" },
    });
  });
});

describe("generateAnchor", () => {
  it("produces a valid Anchor with every field", () => {
    html('<button id="buy" aria-label="Buy it">  Buy\n now </button>');
    const button = q("button");
    button.getBoundingClientRect = () => new DOMRect(100, 50, 200, 40);
    const result = generateAnchor(button, 150, 60);
    expect(result).toEqual({
      ok: true,
      value: {
        version: 1,
        tagName: "button",
        selector: "button#buy",
        stableAttributes: { id: "buy" },
        ariaLabel: "Buy it",
        textExcerpt: "Buy now",
        relativeX: 0.25,
        relativeY: 0.25,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      },
    });
    if (result.ok) expect(parseAnchor(printAnchor(result.value)).ok).toBe(true);
  });

  it("never records a form control's current value", () => {
    html('<input aria-label="Email">');
    const input = q("input") as HTMLInputElement;
    input.value = "secret@example.com";
    const result = generateAnchor(input, 0, 0);
    expect(result.ok).toBe(true);
    if (result.ok) expect(printAnchor(result.value)).not.toContain("secret");
  });

  it("returns an error when the Anchor fails validation", () => {
    const tag = `x-${"a".repeat(70)}`;
    const node = document.body.appendChild(document.createElement(tag));
    const result = generateAnchor(node, 0, 0);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.type).toBe("AnchorValidationError");
  });
});

describe("dom arbitraries", () => {
  it("respect the element and depth limits", () => {
    fc.assert(
      fc.property(domTreeArb, (tree) => {
        const elements = mountDomTree(document, tree);
        expect(elements.length).toBeGreaterThan(0);
        expect(document.body.querySelectorAll("*").length).toBeLessThanOrEqual(MAX_ELEMENTS);
        for (const e of elements) {
          let depth = 0;
          for (let c: Element | null = e; c && c !== document.body; c = c.parentElement) depth++;
          expect(depth).toBeLessThanOrEqual(MAX_DEPTH + 1);
        }
      }),
      { numRuns: 50 },
    );
  });
});
