import type { Anchor } from "@pinpoint/shared";
import { afterEach, describe, expect, it } from "vitest";
import { generateAnchor } from "../src/anchor-generator";
import {
  isUnlocated,
  resolveAnchor,
  resolveReferenceByContent,
  UNLOCATED,
} from "../src/anchor-resolver";
import { createUiRoot, isInsideUiRoot, type UiRoot } from "../src/ui-root";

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

function anchor(overrides: Partial<Anchor>): Anchor {
  return {
    version: 1,
    tagName: "button",
    selector: "body > button",
    stableAttributes: {},
    ariaLabel: null,
    textExcerpt: null,
    relativeX: 0.5,
    relativeY: 0.5,
    viewportWidth: 1024,
    viewportHeight: 768,
    ...overrides,
  };
}

describe("resolveAnchor stable attributes (Req 15.1)", () => {
  it("returns the single element with a recorded stable attribute, ignoring a stale selector", () => {
    html(`<p>a</p><button data-review-id="save">Save</button>`);
    const result = resolveAnchor(
      anchor({ selector: "body > p", stableAttributes: { "data-review-id": "save" } }),
      document,
    );
    expect(result).toBe(q("button"));
  });

  it("checks data-review-id, then data-testid, then id", () => {
    html(
      `<button data-review-id="dup">A</button><button data-review-id="dup" data-testid="t">B</button>` +
        `<button id="x">C</button>`,
    );
    const result = resolveAnchor(
      anchor({
        selector: "nope",
        stableAttributes: { "data-review-id": "dup", "data-testid": "t", id: "x" },
      }),
      document,
    );
    expect(result).toBe(q('[data-testid="t"]'));
  });

  it("matches values that need escaping", () => {
    html(`<button>other</button>`);
    const target = document.createElement("button");
    target.setAttribute("id", '1 "odd" \\ id\n');
    document.body.append(target);
    const result = resolveAnchor(
      anchor({ selector: "invalid[", stableAttributes: { id: '1 "odd" \\ id\n' } }),
      document,
    );
    expect(result).toBe(target);
  });
});

describe("resolveAnchor selector step (Req 15.2, 15.3)", () => {
  it("returns the single selector match when tag and excerpt agree", () => {
    html(`<div><button>Save</button></div><button>Save</button>`);
    const result = resolveAnchor(
      anchor({ selector: "div > button", textExcerpt: "Save" }),
      document,
    );
    expect(result).toBe(q("div > button"));
  });

  it("rejects a selector match whose tag or excerpt differs", () => {
    html(`<div><button>Save</button></div><button>Save</button>`);
    expect(
      resolveAnchor(anchor({ selector: "div > button", textExcerpt: "Saved" }), document),
    ).toBe(UNLOCATED);
    expect(
      resolveAnchor(
        anchor({ tagName: "a", selector: "div > button", textExcerpt: "Save" }),
        document,
      ),
    ).toBe(UNLOCATED);
  });

  it("matches a null stored excerpt only against a null computed excerpt", () => {
    html(`<div><input></div><div><span>text</span></div>`);
    expect(resolveAnchor(anchor({ tagName: "INPUT", selector: "div > input" }), document)).toBe(
      q("input"),
    );
    expect(resolveAnchor(anchor({ tagName: "span", selector: "div > span" }), document)).toBe(
      UNLOCATED,
    );
  });

  it("treats an invalid selector as no match and continues to the label step", () => {
    html(`<button aria-label="Close">x</button><button>y</button>`);
    let result: ReturnType<typeof resolveAnchor> = UNLOCATED;
    expect(() => {
      result = resolveAnchor(anchor({ selector: "button[", ariaLabel: "Close" }), document);
    }).not.toThrow();
    expect(result).toBe(q('[aria-label="Close"]'));
  });
});

describe("resolveAnchor tag plus label or excerpt step (Req 15.4)", () => {
  it("returns the single same-tag element whose label or excerpt equals the stored value", () => {
    html(`<a>Home</a><a>  Pricing\n plans </a><a aria-label="Docs">D</a>`);
    expect(resolveAnchor(anchor({ tagName: "a", textExcerpt: "Pricing plans" }), document)).toBe(
      q("a:nth-of-type(2)"),
    );
    expect(resolveAnchor(anchor({ tagName: "a", ariaLabel: "Docs" }), document)).toBe(
      q("a:nth-of-type(3)"),
    );
  });

  it("returns unlocated when two elements match, or when both values are null (Req 15.5)", () => {
    html(`<a>Home</a><a>Home</a><span>Other</span>`);
    expect(resolveAnchor(anchor({ tagName: "a", textExcerpt: "Home" }), document)).toBe(UNLOCATED);
    expect(resolveAnchor(anchor({ tagName: "span", selector: "div" }), document)).toBe(UNLOCATED);
  });

  it("counts an element once when both its label and excerpt match", () => {
    html(`<button aria-label="Go">Go</button><a>Go</a>`);
    expect(
      resolveAnchor(anchor({ selector: "x", ariaLabel: "Go", textExcerpt: "Go" }), document),
    ).toBe(q("button"));
  });
});

describe("resolveAnchor exclusion and round trip (Req 15.6 to 15.8)", () => {
  it("ignores copies of the target inside the UiRoot at every step", () => {
    html(`<button data-testid="save" aria-label="Save">Save</button>`);
    const target = q("button");
    const generated = generateAnchor(target, 0, 0);
    if (!generated.ok) throw new Error("generation failed");
    root = createUiRoot(document);
    const ui = root;
    const isExcluded = (e: Element): boolean => isInsideUiRoot(ui, e);
    // A light-DOM child of the UiRoot host is reachable by document queries, so it tests exclusion.
    ui.host.append(target.cloneNode(true));
    expect(resolveAnchor(generated.value, document, isExcluded)).toBe(target);
    const noStable = { ...generated.value, stableAttributes: {}, selector: "button" };
    expect(resolveAnchor(noStable, document, isExcluded)).toBe(target);
    expect(resolveAnchor({ ...noStable, selector: "x" }, document, isExcluded)).toBe(target);
    expect(resolveAnchor(noStable, document)).toBe(UNLOCATED);
  });

  it("returns the original element for generated anchors in an unchanged document", () => {
    html(
      `<ul><li><a href="#">One</a></li><li><a href="#">One</a></li></ul>` +
        `<div id="panel"><p>Text</p><p>Text</p></div><input aria-label="Name">`,
    );
    for (const el of Array.from(document.body.querySelectorAll("*"))) {
      const generated = generateAnchor(el, 0, 0);
      if (!generated.ok) throw new Error(`generation failed for ${el.tagName}`);
      expect(resolveAnchor(generated.value, document)).toBe(el);
    }
  });

  it("returns unlocated when a duplicated subtree matches equally at every step", () => {
    html(`<section><h2>Title</h2></section>`);
    const generated = generateAnchor(q("h2"), 0, 0);
    if (!generated.ok) throw new Error("generation failed");
    document.body.append(q("section").cloneNode(true));
    const result = resolveAnchor(generated.value, document);
    expect(isUnlocated(result)).toBe(true);
  });
});

describe("isUnlocated", () => {
  it("distinguishes elements, including ones with a type property, from UNLOCATED", () => {
    expect(isUnlocated(UNLOCATED)).toBe(true);
    expect(isUnlocated(document.createElement("input"))).toBe(false);
  });
});

describe("resolveReferenceByContent (annotation-tools Req 19.4)", () => {
  const main = (excerpt: string) =>
    anchor({ tagName: "main", selector: "main", textExcerpt: excerpt });

  it("returns the selector's single element when it contains every resolved Content_Anchor", () => {
    html(`<main><section class="b">B</section><section class="a">A</section></main>`);
    const stale = main("A B");
    expect(isUnlocated(resolveAnchor(stale, document))).toBe(true);
    expect(resolveReferenceByContent(stale, [q("section.a"), q("section.b")], document)).toBe(
      q("main"),
    );
  });

  it("refuses without contents, with a content outside it, a tag mismatch or several matches", () => {
    html(`<main><section>A</section></main><aside>X</aside>`);
    expect(isUnlocated(resolveReferenceByContent(main("A"), [], document))).toBe(true);
    expect(isUnlocated(resolveReferenceByContent(main("A"), [q("aside")], document))).toBe(true);
    expect(isUnlocated(resolveReferenceByContent(main("A"), [q("main")], document))).toBe(true);
    const wrongTag = anchor({ tagName: "div", selector: "main" });
    expect(isUnlocated(resolveReferenceByContent(wrongTag, [q("section")], document))).toBe(true);
    html(`<main><section>A</section></main><main></main>`);
    expect(isUnlocated(resolveReferenceByContent(main("A"), [q("section")], document))).toBe(true);
  });

  it("never returns an excluded element", () => {
    html(`<main><section>A</section></main>`);
    const excluded = (node: Node) => node === q("main");
    expect(
      isUnlocated(resolveReferenceByContent(main("A"), [q("section")], document, excluded)),
    ).toBe(true);
  });
});
