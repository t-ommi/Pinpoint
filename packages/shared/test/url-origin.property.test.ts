// Feature: pinpoint-mvp, Property 7: Origin normalization and comparison
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { isOriginAllowed, normalizeOrigin } from "../src/index";
import {
  DEFAULT_PORTS,
  buildOrigin,
  buildPageUrl,
  expectedOrigin,
  invalidOriginArb,
  lowerHostArb,
  originPartsArb,
  pageUrlPartsArb,
  recase,
  schemeArb,
  type OriginParts,
  type PortChoice,
  type Scheme,
} from "./arbitraries/url";

/** Small port pool so that generated origins collide often, including cross-scheme defaults. */
const pooledPortArb = (scheme: Scheme): fc.Arbitrary<PortChoice> =>
  fc.oneof(
    fc.constant<PortChoice>({ kind: "none" }),
    fc.constant<PortChoice>({ kind: "default" }),
    fc
      .constantFrom(80, 443, 8080)
      .filter((port) => port !== DEFAULT_PORTS[scheme])
      .map((port): PortChoice => ({ kind: "custom", port })),
  );

/** Origin parts whose host comes from `hosts`, so equal and unequal origins both occur. */
const pooledOriginPartsArb = (hosts: readonly string[]): fc.Arbitrary<OriginParts> =>
  schemeArb.chain((scheme) =>
    fc.record({
      scheme: fc.constant(scheme),
      host: fc.constantFrom(...hosts),
      port: pooledPortArb(scheme),
      schemeCase: fc.array(fc.boolean(), { minLength: 1, maxLength: 5 }),
      hostCase: fc.array(fc.boolean(), { minLength: 1, maxLength: 8 }),
      trailingSlash: fc.boolean(),
    }),
  );

const hostPoolArb = fc.uniqueArray(lowerHostArb, { minLength: 1, maxLength: 3 });

/** A list entry: a valid origin (with its expected normalized form) or an invalid one. */
type Entry = { raw: string; expected: string | null };

const entryArb = (hosts: readonly string[]): fc.Arbitrary<Entry> =>
  fc.oneof(
    {
      weight: 4,
      arbitrary: pooledOriginPartsArb(hosts).map((p) => ({
        raw: buildOrigin(p),
        expected: expectedOrigin(p),
      })),
    },
    invalidOriginArb.map((raw) => ({ raw, expected: null })),
  );

interface Scenario {
  candidate: Entry;
  baseUrl: string;
  baseOrigin: string;
  list: Entry[];
}

const scenarioArb: fc.Arbitrary<Scenario> = hostPoolArb.chain((hosts) =>
  fc
    .record({
      candidate: entryArb(hosts),
      base: fc.tuple(pooledOriginPartsArb(hosts), pageUrlPartsArb).map(([o, page]) => ({
        url: buildPageUrl({
          ...page,
          scheme: o.scheme,
          host: recase(o.host, o.hostCase),
          port: o.port,
          schemeCase: o.schemeCase,
        }),
        origin: expectedOrigin(o),
      })),
      list: fc.array(entryArb(hosts), { maxLength: 5 }),
    })
    .map(({ candidate, base, list }) => ({
      candidate,
      baseUrl: base.url,
      baseOrigin: base.origin,
      list,
    })),
);

describe("Property 7: origin normalization and comparison", () => {
  /** **Validates: Requirements 5.2, 5.4** */
  it("normalizes to lowercase scheme and host with no default port, idempotently", () => {
    fc.assert(
      fc.property(originPartsArb, (parts) => {
        const result = normalizeOrigin(buildOrigin(parts));
        expect(result).toEqual({ ok: true, value: expectedOrigin(parts) });
        if (!result.ok) return;
        const value = result.value;
        expect(value).toBe(value.toLowerCase());
        expect(value.endsWith(`:${DEFAULT_PORTS[parts.scheme]}`)).toBe(false);
        expect(value.endsWith("/")).toBe(false);
        expect(normalizeOrigin(value)).toEqual({ ok: true, value });
      }),
      { numRuns: 300 },
    );
  });

  /** **Validates: Requirements 5.5** */
  it("rejects paths, queries, fragments, userinfo, wildcards and non-http(s) schemes", () => {
    fc.assert(
      fc.property(invalidOriginArb, (raw) => {
        const result = normalizeOrigin(raw);
        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.error.type).toBe("InvalidOrigin");
        expect(result).not.toHaveProperty("value");
      }),
      { numRuns: 300 },
    );
  });

  /** **Validates: Requirements 7.9, 9.2** */
  it("allows an origin exactly when it matches the Base_URL origin or a valid list entry", () => {
    fc.assert(
      fc.property(scenarioArb, ({ candidate, baseUrl, baseOrigin, list }) => {
        const expected =
          candidate.expected !== null &&
          (candidate.expected === baseOrigin ||
            list.some((entry) => entry.expected === candidate.expected));
        expect(
          isOriginAllowed(
            candidate.raw,
            baseUrl,
            list.map((entry) => entry.raw),
          ),
        ).toBe(expected);
      }),
      { numRuns: 500 },
    );
  });

  /** **Validates: Requirements 5.4** */
  it("leaves no duplicates after normalizing and deduplicating a list of valid origins", () => {
    const listArb = hostPoolArb.chain((hosts) =>
      fc.array(pooledOriginPartsArb(hosts), { minLength: 1, maxLength: 20 }),
    );
    fc.assert(
      fc.property(listArb, (partsList) => {
        const normalized = partsList.map((parts) => {
          const result = normalizeOrigin(buildOrigin(parts));
          if (!result.ok) throw new Error(`rejected valid origin ${buildOrigin(parts)}`);
          return result.value;
        });
        const saved = [...new Set(normalized)];
        const distinctExpected = new Set(partsList.map(expectedOrigin));
        expect(saved.length).toBe(distinctExpected.size);
        expect(new Set(saved)).toEqual(distinctExpected);
        // Two entries normalize to the same string exactly when they denote the same origin.
        partsList.forEach((a, i) =>
          partsList.forEach((b, j) => {
            expect(normalized[i] === normalized[j]).toBe(expectedOrigin(a) === expectedOrigin(b));
          }),
        );
      }),
      { numRuns: 300 },
    );
  });
});
