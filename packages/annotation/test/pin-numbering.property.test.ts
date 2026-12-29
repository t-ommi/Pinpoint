// @vitest-environment node
// Feature: pinpoint-mvp, Property 32: Pin numbering is stable
// **Validates: Requirements 18.8, 28.7, 13.8**
import type { Anchor, FeedbackDTO } from "@pinpoint/shared";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createFeedbackStore } from "../src/feedback-store";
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

type Key = { id: string; createdAt: string; pinNumber: number };

/** Unique-id Feedback keys, each paired with whether its Anchor resolves (located). */
const keysArb = fc.uniqueArray(
  fc.record({
    id: idArb,
    createdAt: createdAtArb,
    // Stored numbers, with gaps as left by deleted Feedback (Req 13.8).
    pinNumber: fc.integer({ min: 1, max: 1000 }),
    located: fc.boolean(),
  }),
  { selector: (k) => k.id, maxLength: 25 },
);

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
  pinNumber: k.pinNumber,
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
  it("FeedbackStore shows the stored pinNumber, whatever the located state or server order", async () => {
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
            for (const k of keys) expect(numbersA.get(k.id)).toBe(k.pinNumber);
            // Unlocated Feedback keep their number (Req 18.8) and items() is in ascending order.
            const listed = a.items().map((it) => it.pinNumber);
            expect(listed).toEqual([...listed].sort((x, y) => x - y));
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
