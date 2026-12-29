// Feature: annotation-tools, Property 7: The Reference element is the deepest containing ancestor
// **Validates: Requirements 4.1, 18.2**
//
// For any random element tree with synthetic boxes and any non-empty set of stroke hosts with
// bounding box B, `chooseReference` returns an element whose box contains B, and no element
// strictly between it and the hosts' lowest common ancestor contains B. Within a
// Fixed_Container layer, the result is the container or one of its descendants.
//
// Boundaries the implementation documents, checked exactly here:
// - In a Fixed_Container layer that does not contain B, the result is the container with B
//   clipped to its box (`contains: false`), and the container box contains the clipped bounds.
// - In the page flow, when no element up to `body` (or the top of the tree) contains B, the
//   result is that stop element with `contains: false`.
// - Excluded elements are never chosen, and excluded hosts do not widen the common ancestor.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Rect } from "../src/anchor-generator";
import { chooseReference, type MarkupBox } from "../src/area/reference";
import { FLOW, type LayerKey } from "../src/paint/markup-draft";

const RUNS = { numRuns: 300 };
const TOL = 0.5;

interface Insets {
  readonly l: number;
  readonly t: number;
  readonly r: number;
  readonly b: number;
}

interface Scenario {
  readonly n: number;
  /** `parents[i]` is the parent index of node i; node 0 is the top of the tree. */
  readonly parents: readonly number[];
  readonly root: Rect;
  /** Insets of each node's box inside its parent's box; negative values overflow the parent. */
  readonly insets: readonly Insets[];
  /** Node 1 is `document.body` (child of node 0) when true and n >= 2. */
  readonly useBody: boolean;
  readonly excluded: readonly boolean[];
  readonly hosts: readonly number[];
  /** Node whose box B is derived from, and per-side offsets that cross the 0.5 px tolerance. */
  readonly boxFrom: number;
  readonly offsets: Insets;
  /** 0: page flow; 1: a Fixed_Container on the LCA's chain; 2: any node as Fixed_Container. */
  readonly layerMode: 0 | 1 | 2;
  readonly layerPick: number;
}

/** Dyadic offsets (multiples of 0.25) keep every comparison exact in floating point. */
const offsetArb = fc.oneof(
  { weight: 2, arbitrary: fc.constant(0) },
  { weight: 3, arbitrary: fc.constantFrom(-0.75, -0.5, -0.25, 0.25, 0.5, 0.75) },
  { weight: 3, arbitrary: fc.integer({ min: -120, max: 120 }) },
);
const insetArb = fc.integer({ min: -30, max: 150 });
const insetsArb = fc.record({ l: insetArb, t: insetArb, r: insetArb, b: insetArb });
const offsetsArb = fc.record({ l: offsetArb, t: offsetArb, r: offsetArb, b: offsetArb });

const scenarioArb: fc.Arbitrary<Scenario> = fc.integer({ min: 1, max: 14 }).chain((n) =>
  fc.record({
    n: fc.constant(n),
    parents: fc.tuple(
      ...Array.from({ length: n }, (_, i) =>
        i === 0 ? fc.constant(-1) : fc.integer({ min: 0, max: i - 1 }),
      ),
    ),
    root: fc.record({
      left: fc.integer({ min: -50, max: 50 }),
      top: fc.integer({ min: -50, max: 50 }),
      width: fc.integer({ min: 0, max: 1200 }),
      height: fc.integer({ min: 0, max: 1200 }),
    }),
    insets: fc.array(insetsArb, { minLength: n, maxLength: n }),
    useBody: fc.boolean(),
    excluded: fc.array(
      fc.integer({ min: 0, max: 5 }).map((v) => v === 0),
      { minLength: n, maxLength: n },
    ),
    hosts: fc.uniqueArray(fc.integer({ min: 0, max: n - 1 }), { minLength: 1, maxLength: n }),
    boxFrom: fc.integer({ min: 0, max: n - 1 }),
    offsets: offsetsArb,
    layerMode: fc.constantFrom(0 as const, 1 as const, 2 as const),
    layerPick: fc.nat({ max: 100 }),
  }),
);

/** Independent containment check: B lies inside `r` within 0.5 px on every side. */
function contains(r: Rect, b: MarkupBox): boolean {
  return (
    b.left >= r.left - TOL &&
    b.top >= r.top - TOL &&
    b.right <= r.left + r.width + TOL &&
    b.bottom <= r.top + r.height + TOL
  );
}

function build(s: Scenario) {
  const parents = [...s.parents];
  const body = s.useBody && s.n >= 2;
  if (body) parents[1] = 0;
  const nodes: Element[] = Array.from({ length: s.n }, (_, i) =>
    body && i === 1 ? document.body : document.createElement("div"),
  );
  const rects: Rect[] = [];
  for (let i = 0; i < s.n; i++) {
    if (i === 0) {
      rects.push(s.root);
      continue;
    }
    const p = rects[parents[i]!]!;
    const ins = s.insets[i]!;
    const left = p.left + ins.l;
    const top = p.top + ins.t;
    rects.push({
      left,
      top,
      width: Math.max(0, p.left + p.width - ins.r - left),
      height: Math.max(0, p.top + p.height - ins.b - top),
    });
  }
  const index = new Map(nodes.map((el, i) => [el, i]));
  const idx = (el: Element): number => {
    const i = index.get(el);
    if (i === undefined) throw new Error("element outside the synthetic tree");
    return i;
  };
  const excluded = [...s.excluded];

  /** Ancestor chain of node i, inclusive, from i up to node 0. */
  const chainOf = (i: number): number[] => {
    const out: number[] = [];
    for (let k = i; k !== -1; k = k === 0 ? -1 : parents[k]!) out.push(k);
    return out;
  };

  const lcaOf = (): number | null => {
    const usable = s.hosts.filter((h) => !excluded[h]);
    if (usable.length === 0) return null;
    const shared = usable
      .map((h) => new Set(chainOf(h)))
      .reduce((a, c) => new Set([...a].filter((x) => c.has(x))));
    // The deepest shared ancestor is the first shared node on any host's chain.
    return chainOf(usable[0]!).find((k) => shared.has(k)) ?? null;
  };

  let lca = lcaOf();
  let container: number | null = null;
  if (s.layerMode === 1 && lca !== null) {
    const chain = chainOf(lca);
    container = chain[s.layerPick % chain.length]!;
  } else if (s.layerMode === 2) {
    container = s.layerPick % s.n;
  }
  // The layer comes from samples that ignore the Pinpoint_UI_Root, so it is never excluded.
  // Clearing the flag can make an excluded host usable, so the LCA is computed again.
  if (container !== null) {
    excluded[container] = false;
    lca = lcaOf();
  }

  const r = rects[s.boxFrom]!;
  const o = s.offsets;
  const left = r.left - o.l;
  const top = r.top - o.t;
  const bounds: MarkupBox = {
    left,
    top,
    right: Math.max(left, r.left + r.width + o.r),
    bottom: Math.max(top, r.top + r.height + o.b),
  };

  return {
    nodes,
    rects,
    parents,
    excluded,
    body,
    lca,
    container,
    bounds,
    chainOf,
    idx,
    env: {
      rectOf: (el: Element): Rect => rects[idx(el)]!,
      parentOf: (el: Element): Element | null => {
        const i = idx(el);
        return i === 0 ? null : nodes[parents[i]!]!;
      },
      isExcluded: (el: Element): boolean => excluded[idx(el)]!,
    },
  };
}

describe("Property 7: The Reference element is the deepest containing ancestor", () => {
  it("chooses the deepest containing ancestor of the hosts, inside the layer", () => {
    fc.assert(
      fc.property(scenarioArb, (s) => {
        const t = build(s);
        const layer: LayerKey = t.container === null ? FLOW : t.nodes[t.container]!;
        const result = chooseReference(
          s.hosts.map((h) => t.nodes[h]!),
          t.bounds,
          layer,
          t.env,
        );

        // No usable host: nothing to choose.
        if (t.lca === null) {
          expect(result).toBeNull();
          return;
        }
        const lcaChain = t.chainOf(t.lca);
        const isAncestorContainer = t.container !== null && lcaChain.includes(t.container);

        // Fixed_Container layer whose container is not above the hosts: stay in the layer.
        if (t.container !== null && !isAncestorContainer) {
          expect(result).not.toBeNull();
          expect(result!.element).toBe(t.nodes[t.container]);
          checkContainerResult(t, t.container, result!);
          return;
        }

        const stopAt = isAncestorContainer ? lcaChain.indexOf(t.container!) : -1;
        const walk = stopAt === -1 ? lcaChain : lcaChain.slice(0, stopAt + 1);
        const candidates = walk.filter((k) => !t.excluded[k]);

        if (candidates.length === 0) {
          // Only possible in the page flow: the whole chain is excluded.
          expect(t.container).toBeNull();
          expect(result).toBeNull();
          return;
        }
        expect(result).not.toBeNull();
        const chosen = t.idx(result!.element);

        // On the chain from the LCA, never excluded.
        expect(walk).toContain(chosen);
        expect(t.excluded[chosen]).toBe(false);

        // Deepest: no usable element strictly between the LCA and the result contains B.
        for (const k of walk.slice(0, walk.indexOf(chosen))) {
          if (!t.excluded[k]) expect(contains(t.rects[k]!, t.bounds)).toBe(false);
        }

        if (result!.contains) {
          // The chosen box contains B, and B is returned unchanged.
          expect(result!.bounds).toEqual(t.bounds);
          expect(contains(t.rects[chosen]!, result!.bounds)).toBe(true);
        }

        if (t.container !== null) {
          // Fixed_Container layer: the container or one of its descendants.
          expect(t.chainOf(chosen)).toContain(t.container);
          if (!result!.contains) {
            expect(chosen).toBe(t.container);
            checkContainerResult(t, t.container, result!);
          }
          return;
        }

        // Page flow: when no usable element up to the stop contains B, the result is the stop
        // element (`body`, or the topmost usable element) with B unchanged.
        const bodyAt = t.body ? candidates.indexOf(1) : -1;
        const flowWalk = bodyAt === -1 ? candidates : candidates.slice(0, bodyAt + 1);
        const containing = flowWalk.find((k) => contains(t.rects[k]!, t.bounds));
        if (containing !== undefined) {
          expect(result).toEqual({
            element: t.nodes[containing],
            bounds: t.bounds,
            contains: true,
          });
        } else {
          expect(result).toEqual({
            element: t.nodes[flowWalk[flowWalk.length - 1]!],
            bounds: t.bounds,
            contains: false,
          });
        }
      }),
      RUNS,
    );
  });
});

/**
 * A result at the Fixed_Container: either the container contains B, or B is clipped to the
 * container box (each side clamped into it) and the container box contains the clipped bounds.
 */
function checkContainerResult(
  t: ReturnType<typeof build>,
  container: number,
  result: { element: Element; bounds: MarkupBox; contains: boolean },
): void {
  const r = t.rects[container]!;
  const inside = contains(r, t.bounds);
  expect(result.contains).toBe(inside);
  if (inside) {
    expect(result.bounds).toEqual(t.bounds);
    return;
  }
  const cx = (v: number): number => Math.min(r.left + r.width, Math.max(r.left, v));
  const cy = (v: number): number => Math.min(r.top + r.height, Math.max(r.top, v));
  expect(result.bounds).toEqual({
    left: cx(t.bounds.left),
    top: cy(t.bounds.top),
    right: cx(t.bounds.right),
    bottom: cy(t.bounds.bottom),
  });
  expect(contains(r, result.bounds)).toBe(true);
}
