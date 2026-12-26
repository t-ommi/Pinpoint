// Feature: pinpoint-mvp, Property 13: Equivalent URLs share one Canonical_URL
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { normalizePageUrl } from "../src/index";
import {
  buildPageUrl,
  fragmentArb,
  pageUrlPartsArb,
  paramValueArb,
  recase,
  trackingParamNameArb,
  type PageUrlParts,
  type PortChoice,
  type QueryParam,
} from "./arbitraries/url";

/** Decoded parameter name; malformed percent-encoding falls back to the raw name. */
function decodedName(name: string): string {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

/** Inserts each `[position, param]` into `params`, clamping positions to the current length. */
function insertAt(
  params: readonly QueryParam[],
  inserts: readonly (readonly [number, QueryParam])[],
): QueryParam[] {
  const out = [...params];
  for (const [at, param] of inserts) out.splice(Math.min(at, out.length), 0, param);
  return out;
}

/**
 * Reorders `params` by `keys` (one random sort key per parameter), then puts parameters that
 * share a decoded name back into their original relative order. Only the order across
 * different names changes.
 */
function reorderAcrossNames(params: readonly QueryParam[], keys: readonly number[]): QueryParam[] {
  const order = params
    .map((_, index) => index)
    .sort((a, b) => (keys[a] ?? 0) - (keys[b] ?? 0) || a - b);
  const groups = new Map<string, number[]>();
  for (const index of params.keys()) {
    const name = decodedName(params[index]!.name);
    const group = groups.get(name) ?? [];
    group.push(index);
    groups.set(name, group);
  }
  // Slot i of the result takes the next unused original index from its parameter's group.
  const cursor = new Map<string, number>();
  return order.map((index) => {
    const name = decodedName(params[index]!.name);
    const next = cursor.get(name) ?? 0;
    cursor.set(name, next + 1);
    return params[groups.get(name)![next]!]!;
  });
}

/** Toggles between no port and the explicit default port; custom ports stay unchanged. */
function togglePort(port: PortChoice, toggle: boolean): PortChoice {
  if (!toggle || port.kind === "custom") return port;
  return port.kind === "none" ? { kind: "default" } : { kind: "none" };
}

interface Variation {
  fragment: { change: boolean; value: string | null };
  tracking: (readonly [number, QueryParam])[];
  reorderKeys: number[] | null;
  schemeCase: boolean[] | null;
  hostCase: boolean[] | null;
  togglePort: boolean;
}

const trackingParamArb: fc.Arbitrary<QueryParam> = fc.record({
  name: trackingParamNameArb,
  value: fc.option(paramValueArb, { freq: 4 }),
});

const variationArb: fc.Arbitrary<Variation> = fc.record({
  fragment: fc.record({ change: fc.boolean(), value: fc.option(fragmentArb) }),
  tracking: fc.array(fc.tuple(fc.nat({ max: 8 }), trackingParamArb), { maxLength: 4 }),
  reorderKeys: fc.option(fc.array(fc.nat(), { minLength: 10, maxLength: 10 })),
  schemeCase: fc.option(fc.array(fc.boolean(), { minLength: 1, maxLength: 5 })),
  hostCase: fc.option(fc.array(fc.boolean(), { minLength: 1, maxLength: 16 })),
  togglePort: fc.boolean(),
});

/** Applies a random combination of the transformations listed in Req 7.7. */
function applyVariation(base: PageUrlParts, v: Variation): PageUrlParts {
  let params = insertAt(base.params, v.tracking);
  if (v.reorderKeys) params = reorderAcrossNames(params, v.reorderKeys);
  return {
    ...base,
    params,
    // Empty `&&` segments carry no parameter; keep them so positions shift with the edits.
    fragment: v.fragment.change ? v.fragment.value : base.fragment,
    schemeCase: v.schemeCase ?? base.schemeCase,
    host: v.hostCase ? recase(base.host, v.hostCase) : base.host,
    port: togglePort(base.port, v.togglePort),
  };
}

describe("Property 13: equivalent URLs share one Canonical_URL", () => {
  /** **Validates: Requirements 7.7** */
  it("URLs differing only in fragment, tracking params, cross-name order, case or default port normalize identically", () => {
    fc.assert(
      fc.property(pageUrlPartsArb, variationArb, (base, variation) => {
        const original = buildPageUrl(base);
        const variant = buildPageUrl(applyVariation(base, variation));
        const a = normalizePageUrl(original);
        const b = normalizePageUrl(variant);
        expect(a.ok).toBe(true);
        expect(b.ok).toBe(true);
        if (!a.ok || !b.ok) return;
        expect(b.value).toBe(a.value);
      }),
      { numRuns: 300 },
    );
  });
});
