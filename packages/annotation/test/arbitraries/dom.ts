// fast-check generators for random host documents (Properties 21, 22 and 27).
//
// A tree is generated as plain data, then mounted into `document.body`. Mounting stops at
// MAX_ELEMENTS elements and the generator never nests deeper than MAX_DEPTH (body children are
// depth 1). IDs come in three kinds: unique (numbered per mount), duplicated (drawn from a small
// pool) and generated-looking (`:r1:`, 4+ digits). A node marked `duplicate` is mounted twice
// as adjacent siblings, which produces duplicated subtrees with equal text and attributes.
import * as fc from "fast-check";

export const MAX_ELEMENTS = 40;
export const MAX_DEPTH = 6;

export type IdSpec =
  | { readonly kind: "unique" }
  | { readonly kind: "duplicated"; readonly value: string }
  | { readonly kind: "generated"; readonly value: string };

export interface NodeSpec {
  readonly tag: string;
  readonly id: IdSpec | null;
  readonly testId: string | null;
  readonly reviewId: string | null;
  readonly ariaLabel: string | null;
  readonly contentEditable: boolean;
  /** Text appended as a text node before the children. */
  readonly text: string;
  readonly duplicate: boolean;
  readonly children: readonly NodeSpec[];
}

const CONTAINER_TAGS = ["div", "span", "p", "section", "ul", "li", "button", "a", "h1", "x-card"];
const LEAF_TAGS = ["input", "textarea", "select", "img"];
const VOID_TAGS = new Set(["input", "img"]);

/** Values that need CSS escaping, plus plain ones. */
const awkwardValueArb = fc.constantFrom(
  "main",
  "cta",
  "a b",
  "1st",
  "-9",
  'q"x',
  "a\\b",
  "x.y#z",
  "été",
  "\u{1F600}",
);

const idArb: fc.Arbitrary<IdSpec | null> = fc.oneof(
  { weight: 4, arbitrary: fc.constant(null) },
  { weight: 2, arbitrary: fc.constant<IdSpec>({ kind: "unique" }) },
  {
    weight: 2,
    arbitrary: awkwardValueArb.map((value): IdSpec => ({ kind: "duplicated", value })),
  },
  {
    weight: 1,
    arbitrary: fc
      .constantFrom(":r1:", ":R2a:", "ember1234", "el-20240101", "x98765")
      .map((value): IdSpec => ({ kind: "generated", value })),
  },
);

const optionalValueArb = fc.option(awkwardValueArb, { nil: null, freq: 3 });

const textArb = fc.oneof(
  { weight: 2, arbitrary: fc.constant("") },
  {
    weight: 3,
    arbitrary: fc
      .array(fc.constantFrom("Save", "Buy now", "  ", "\n\t", "é", "\u{1F600}", "x"), {
        maxLength: 6,
      })
      .map((parts) => parts.join(" ")),
  },
  { weight: 1, arbitrary: fc.string({ minLength: 100, maxLength: 160 }) },
);

function nodeArb(depth: number): fc.Arbitrary<NodeSpec> {
  const canNest = depth < MAX_DEPTH;
  const tagArb = canNest
    ? fc.oneof(
        { weight: 5, arbitrary: fc.constantFrom(...CONTAINER_TAGS) },
        {
          weight: 1,
          arbitrary: fc.constantFrom(...LEAF_TAGS),
        },
      )
    : fc.constantFrom(...CONTAINER_TAGS, ...LEAF_TAGS);
  return tagArb.chain((tag) => {
    const leaf = !canNest || LEAF_TAGS.includes(tag);
    const childrenArb: fc.Arbitrary<NodeSpec[]> = leaf
      ? fc.constant([])
      : fc.array(nodeArb(depth + 1), { maxLength: depth < 3 ? 4 : 2 });
    return fc.record({
      tag: fc.constant(tag),
      id: idArb,
      testId: optionalValueArb,
      reviewId: fc.option(awkwardValueArb, { nil: null, freq: 6 }),
      ariaLabel: fc.option(textArb, { nil: null, freq: 3 }),
      contentEditable: fc.boolean().map((b) => b && !leaf && tag === "div"),
      text: VOID_TAGS.has(tag) ? fc.constant("") : textArb,
      duplicate: fc.integer({ min: 0, max: 3 }).map((n) => n === 0),
      children: childrenArb,
    });
  });
}

/** A forest of body children. */
export const domTreeArb: fc.Arbitrary<NodeSpec[]> = fc.array(nodeArb(1), {
  minLength: 1,
  maxLength: 5,
});

/**
 * Replaces `doc.body`'s children with the tree and returns every mounted element in document
 * order. At most MAX_ELEMENTS elements are created; later nodes are dropped.
 */
export function mountDomTree(doc: Document, tree: readonly NodeSpec[]): Element[] {
  doc.body.replaceChildren();
  const created: Element[] = [];
  let uniqueCounter = 0;

  const buildAll = (specs: readonly NodeSpec[], parent: Element): void => {
    for (const spec of specs) {
      const copies = spec.duplicate ? 2 : 1;
      for (let i = 0; i < copies; i++) build(spec, parent);
    }
  };

  const build = (spec: NodeSpec, parent: Element): void => {
    if (created.length >= MAX_ELEMENTS) return;
    const node = doc.createElement(spec.tag);
    created.push(node);
    if (spec.id) {
      node.id = spec.id.kind === "unique" ? `uid-${uniqueCounter++}` : spec.id.value;
    }
    if (spec.testId !== null) node.setAttribute("data-testid", spec.testId);
    if (spec.reviewId !== null) node.setAttribute("data-review-id", spec.reviewId);
    if (spec.ariaLabel !== null) node.setAttribute("aria-label", spec.ariaLabel);
    if (spec.contentEditable) node.setAttribute("contenteditable", "true");
    if (spec.text !== "") {
      if (spec.tag === "select") {
        if (created.length < MAX_ELEMENTS) {
          const option = doc.createElement("option");
          option.textContent = spec.text;
          node.appendChild(option);
          created.push(option);
        }
      } else node.appendChild(doc.createTextNode(spec.text));
    }
    parent.appendChild(node);
    buildAll(spec.children, node);
  };

  buildAll(tree, doc.body);
  return created;
}
