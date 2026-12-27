// @vitest-environment node
// Feature: pinpoint-mvp, Property 32: Pin numbering is stable
// **Validates: Requirements 18.2, 18.8, 28.7**
import type { Anchor, FeedbackDTO } from "@pinpoint/shared";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { assignPinNumbers, createFeedbackStore } from "../src/feedback-store";
import type { ApiClient } from "../src/hosts";

const RUNS = { numRuns: 200 };

/** A few base instants plus small offsets, so equal timestamps (ties broken by id) are common. */
const createdAtArb = fc
  .tuple(
    fc.constantFrom(Date.UTC(2026, 0, 1), Date.UTC(2026, 5, 15, 12), Date.UTC(2027, 11, 31)),
    fc.integer({ min: 0, max: 3 }),
  )
  .map(([base, offset]) => new Date(base + offset * 1000).toISOString());

/** Ids from a small alphabet, including characters whose code-unit order differs from locale order. */
const idArb = fc.string({
  unit: fc.constantFrom("a", "b", "B", "Z", "_", "-", "0", "9", "é"),
  minLength: 1,
  maxLength: 4,
});

type Key = { id: string; createdAt: string };

/** Unique-id Feedback keys, each paired with whether its Anchor resolves (located). */
const keysArb = fc.uniqueArray(
  fc.record({ id: idArb, createdAt: createdAtArb, located: fc.boolean() }),
  { selector: (k) => k.id, maxLength: 25 },
);

/** Independent model of Req 18.2: 1 + the number of Feedback strictly before it in (createdAt, id). */
function expectedNumber(key: Key, all: readonly Key[]): number {
  const t = Date.parse(key.createdAt);
  const before = all.filter((o) => {
    const ot = Date.parse(o.createdAt);
    return ot < t || (ot === t && o.id < key.id);
  });
  return before.length + 1;
}

/** Fisher-Yates shuffle driven by fast-check-generated swap indices. */
function permute<T>(list: readonly T[], seeds: readonly number[]): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = (seeds[i % Math.max(seeds.length, 1)] ?? 0) % (i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

const anchorFor = (id: string): Anchor => ({
  version: 1,
  tagName: "button",
  selector: "#x",
  stableAttributes: { id },
  ariaLabel: null,
  textExcerpt: null,
  relativeX: 0.5,
  relativeY: 0.5,
  viewportWidth: 1280,
  viewportHeight: 800,
});

const toDto = (k: Key): FeedbackDTO => ({
  id: k.id,
  projectId: "p",
  pageId: "page",
  canonicalUrl: "https://example.test/",
  authorId: "u",
  authorName: "U",
  title: `Title ${k.id}`,
  body: "Body",
  category: "Other",
  status: "Open",
  anchor: anchorFor(k.id),
  createdAt: k.createdAt,
  resolvedAt: null,
  priority: "None",
  environment: null,
  pinNumber: 1,
  contentVersion: 1,
  editedAt: null,
});

/** Loads `keys` into a real FeedbackStore whose resolver locates exactly the `located` ids. */
async function loadStore(keys: readonly (Key & { located: boolean })[]) {
  const locatedIds = new Set(keys.filter((k) => k.located).map((k) => k.id));
  const api: Pick<ApiClient, "listPageFeedback"> = {
    listPageFeedback: () => Promise.resolve({ ok: true, data: keys.map(toDto) }),
  };
  const store = createFeedbackStore<{ id: string }>({
    api,
    resolve: (anchor) => {
      const id = anchor.stableAttributes.id ?? "";
      return locatedIds.has(id) ? { id } : null;
    },
  });
  const loaded = new Promise<void>((done) => {
    store.subscribe(() => {
      if (store.loadState.kind === "loaded") done();
    });
  });
  store.setPageUrl("https://example.test/");
  await loaded;
  return store;
}

describe("Property 32: Pin numbering is stable", () => {
  it("assignPinNumbers gives 1..n exactly once, in ascending (createdAt, id)", () => {
    fc.assert(
      fc.property(keysArb, (keys) => {
        const numbers = assignPinNumbers(keys);
        expect(numbers.size).toBe(keys.length);
        const sorted = [...numbers.values()].sort((a, b) => a - b);
        expect(sorted).toEqual(keys.map((_, i) => i + 1));
        for (const k of keys) expect(numbers.get(k.id)).toBe(expectedNumber(k, keys));
      }),
      RUNS,
    );
  });

  it("assignPinNumbers does not depend on input order", () => {
    fc.assert(
      fc.property(keysArb, fc.array(fc.nat(), { maxLength: 30 }), (keys, seeds) => {
        const shuffled = permute(keys, seeds);
        expect(assignPinNumbers(shuffled)).toEqual(assignPinNumbers(keys));
      }),
      RUNS,
    );
  });

  it("FeedbackStore numbers depend only on (createdAt, id), not on located state or order", async () => {
    await fc.assert(
      fc.asyncProperty(
        keysArb,
        fc.array(fc.boolean(), { maxLength: 25 }),
        fc.array(fc.nat(), { maxLength: 30 }),
        async (keys, otherLocated, seeds) => {
          // Same Feedback, different located state and server order.
          const variant = permute(
            keys.map((k, i) => ({ ...k, located: otherLocated[i] ?? !k.located })),
            seeds,
          );
          const a = await loadStore(keys);
          const b = await loadStore(variant);
          try {
            const numbersA = new Map(a.items().map((it) => [it.feedback.id, it.pinNumber]));
            const numbersB = new Map(b.items().map((it) => [it.feedback.id, it.pinNumber]));
            expect(numbersA).toEqual(numbersB);
            for (const k of keys) expect(numbersA.get(k.id)).toBe(expectedNumber(k, keys));
            // Unlocated Feedback keep their number (Req 18.8) and items() lists 1..n in order.
            expect(a.items().map((it) => it.pinNumber)).toEqual(keys.map((_, i) => i + 1));
            for (const it of a.items()) {
              expect(it.target !== null).toBe(keys.find((k) => k.id === it.feedback.id)!.located);
            }
          } finally {
            a.destroy();
            b.destroy();
          }
        },
      ),
      RUNS,
    );
  });
});
