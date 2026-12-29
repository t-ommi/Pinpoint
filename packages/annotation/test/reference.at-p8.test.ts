// Feature: annotation-tools, Property 8: Layer check accepts exactly single-layer Markup
// **Validates: Requirements 18.2, 18.3, 18.8**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { checkLayers, layerOf } from "../src/area/reference";
import { FLOW, type LayerKey } from "../src/paint/markup-draft";

const RUNS = { numRuns: 200 };

/**
 * A synthetic forest: node `i` has a parent index in `[-1, i - 1]` (-1 is a root) and a CSS
 * `position`. Small sizes keep collisions between hosts, and between layers, frequent.
 */
type TreeSpec = { parents: number[]; positions: string[] };

const treeArb: fc.Arbitrary<TreeSpec> = fc.integer({ min: 1, max: 12 }).chain((n) =>
  fc.record({
    parents: fc.tuple(...Array.from({ length: n }, (_, i) => fc.integer({ min: -1, max: i - 1 }))),
    positions: fc.array(
      // Weight toward in-flow positions so both FLOW and container layers show up.
      fc.oneof(
        { weight: 3, arbitrary: fc.constantFrom("static", "relative", "absolute") },
        { weight: 1, arbitrary: fc.constantFrom("fixed", "sticky") },
      ),
      { minLength: n, maxLength: n },
    ),
  }),
);

/** One Stroke samples hosts; one Arrow has a start and an end host. Values are node indices. */
type MarkupSpec = { strokes: number[][]; arrows: [number, number][] };

/** Markup on a tree of `n` nodes. Empty Markup stands for a base shape alone. */
function markupArb(n: number): fc.Arbitrary<MarkupSpec> {
  const node = fc.integer({ min: 0, max: n - 1 });
  return fc.record({
    strokes: fc.array(fc.array(node, { minLength: 1, maxLength: 6 }), { maxLength: 4 }),
    arrows: fc.array(fc.tuple(node, node), { maxLength: 3 }),
  });
}

/** A draft Group of 1 to 4 Group_Items, each with its own Markup, on one tree. */
const caseArb = treeArb.chain((tree) =>
  fc.record({
    tree: fc.constant(tree),
    items: fc.array(markupArb(tree.parents.length), { minLength: 1, maxLength: 4 }),
  }),
);

function buildTree(spec: TreeSpec) {
  const nodes: Element[] = spec.parents.map(() => document.createElement("div"));
  const index = new Map<Element, number>(nodes.map((el, i) => [el, i]));
  const at = (el: Element): number => index.get(el) ?? -1;
  const parentOf = (el: Element): Element | null => nodes[spec.parents[at(el)] ?? -1] ?? null;
  const positionOf = (el: Element): string => spec.positions[at(el)] ?? "static";
  return { nodes, parentOf, positionOf };
}

/** The model layer of node `i`: the nearest fixed or sticky node on its path to the root. */
function modelLayer(spec: TreeSpec, nodes: Element[], i: number): LayerKey {
  for (let k = i; k !== -1; k = spec.parents[k] ?? -1) {
    const pos = spec.positions[k];
    if (pos === "fixed" || pos === "sticky") return nodes[k] as Element;
  }
  return FLOW;
}

/** The Strokes and Arrows of one Markup, with layer sets read through `layerOf`. */
function draftItems(
  markup: MarkupSpec,
  nodes: Element[],
  opts: Parameters<typeof layerOf>[1],
): { layers: ReadonlySet<LayerKey> }[] {
  const layer = (i: number): LayerKey => layerOf(nodes[i] as Element, opts);
  return [
    ...markup.strokes.map((samples) => ({ layers: new Set<LayerKey>(samples.map(layer)) })),
    ...markup.arrows.map(([s, e]) => ({ layers: new Set<LayerKey>([layer(s), layer(e)]) })),
  ];
}

/** The model union of layer keys over every sampled host of one Markup. */
function modelUnion(spec: TreeSpec, nodes: Element[], markup: MarkupSpec): Set<LayerKey> {
  const hosts = [...markup.strokes.flat(), ...markup.arrows.flat()];
  return new Set(hosts.map((i) => modelLayer(spec, nodes, i)));
}

function expectMatchesModel(result: ReturnType<typeof checkLayers>, union: Set<LayerKey>): void {
  if (union.size > 1) {
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("mixed_layers");
    expect(new Set(result.layers)).toEqual(union);
    expect(result.layers).toHaveLength(union.size);
  } else {
    expect(result).toEqual({ ok: true, layer: [...union][0] ?? null });
  }
}

describe("Property 8: Layer check accepts exactly single-layer Markup", () => {
  it("rejects with mixed_layers iff the union of layer sets has more than one key", () => {
    fc.assert(
      fc.property(caseArb, ({ tree, items }) => {
        const { nodes, parentOf, positionOf } = buildTree(tree);
        // All Group_Items share one lookup cache, as the PaintSurface does across Strokes.
        const cache = new WeakMap<Element, Element | null>();
        for (const markup of items) {
          const result = checkLayers(draftItems(markup, nodes, { parentOf, positionOf, cache }));
          expectMatchesModel(result, modelUnion(tree, nodes, markup));
        }
      }),
      RUNS,
    );
  });

  it("checks each Group_Item alone, whatever the other Group_Items hold", () => {
    fc.assert(
      fc.property(caseArb, ({ tree, items }) => {
        const { nodes, parentOf, positionOf } = buildTree(tree);
        const opts = { parentOf, positionOf };
        // Check the items in reverse order with a shared cache, so earlier lookups of other
        // items' hosts are already cached. Each result still matches the item's own Markup.
        const cache = new WeakMap<Element, Element | null>();
        const perItem = items
          .map((markup, i) => ({ markup, i }))
          .reverse()
          .map(({ markup, i }) => ({
            i,
            result: checkLayers(draftItems(markup, nodes, { ...opts, cache })),
          }))
          .sort((a, b) => a.i - b.i)
          .map(({ result }) => result);
        items.forEach((markup, i) => {
          expectMatchesModel(
            perItem[i] as ReturnType<typeof checkLayers>,
            modelUnion(tree, nodes, markup),
          );
        });
        // A Group whose items each sit on one layer passes per item even when the layers differ
        // across items, while the merged Markup is rejected exactly when the layers differ.
        const okLayers = perItem.flatMap((r) => (r.ok && r.layer !== null ? [r.layer] : []));
        if (okLayers.length === perItem.length) {
          const merged = checkLayers(items.flatMap((m) => draftItems(m, nodes, opts)));
          expect(merged.ok).toBe(new Set(okLayers).size <= 1);
        }
      }),
      RUNS,
    );
  });
});
