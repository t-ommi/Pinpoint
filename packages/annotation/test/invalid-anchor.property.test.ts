// @vitest-environment node
// Feature: pinpoint-mvp, Property 26: Invalid stored Anchors become unlocated without data loss
//
// For any list of Feedback whose stored Anchors are a random mix of valid and invalid values, the
// FeedbackStore keeps every Feedback, marks each Feedback with an invalid Anchor as unlocated,
// and renders no Pin for it.
//
// **Validates: Requirements 14.9**
import type { Anchor, FeedbackDTO } from "@pinpoint/shared";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { anchorArb } from "../../shared/test/arbitraries/anchor";
import { createFeedbackStore } from "../src/feedback-store";
import type { ApiClient } from "../src/hosts";

const PAGE_URL = "https://example.test/page";

type Target = { readonly anchor: Anchor };

/** Required top-level keys of an Anchor version 1 object. */
const ANCHOR_KEYS = [
  "version",
  "tagName",
  "selector",
  "stableAttributes",
  "ariaLabel",
  "textExcerpt",
  "relativeX",
  "relativeY",
  "viewportWidth",
  "viewportHeight",
] as const;

/** One change that makes a valid Anchor fail the Anchor_Parser (Req 14.4). */
type Mutation = (anchor: Record<string, unknown>) => unknown;

const mutationArb: fc.Arbitrary<Mutation> = fc.oneof(
  // Unsupported or malformed version.
  fc
    .constantFrom<unknown>(0, 2, -1, 1.5, "1", null, true)
    .map((version) => (a: Record<string, unknown>) => ({ ...a, version })),
  // Missing required field.
  fc.constantFrom(...ANCHOR_KEYS).map((key) => (a: Record<string, unknown>) => {
    const copy = { ...a };
    delete copy[key];
    return copy;
  }),
  // Field not defined in the schema.
  fc
    .constantFrom("extra", "selectorV2", "__proto__x", "Version")
    .map((key) => (a: Record<string, unknown>) => ({ ...a, [key]: "x" })),
  // Wrong type.
  fc
    .tuple(
      fc.constantFrom(...ANCHOR_KEYS.filter((k) => k !== "version")),
      fc.constantFrom<unknown>(42, "text", [], { nested: true }, false),
    )
    .filter(([key, value]) => {
      // Keep only values whose type differs from the field's type.
      if (key === "stableAttributes") return typeof value !== "object" || Array.isArray(value);
      if (key === "ariaLabel" || key === "textExcerpt" || key === "tagName" || key === "selector")
        return typeof value !== "string";
      return typeof value !== "number";
    })
    .map(([key, value]) => (a: Record<string, unknown>) => ({ ...a, [key]: value })),
  // Outside the bounds of Req 14.2.
  fc
    .constantFrom<[string, unknown]>(
      ["tagName", ""],
      ["tagName", "a".repeat(65)],
      ["selector", ""],
      ["selector", "a".repeat(1025)],
      ["ariaLabel", "a".repeat(257)],
      ["textExcerpt", "a".repeat(121)],
      ["relativeX", -0.01],
      ["relativeX", 1.01],
      ["relativeY", Number.NaN],
      ["relativeY", Number.POSITIVE_INFINITY],
      ["viewportWidth", 0],
      ["viewportWidth", 100_001],
      ["viewportHeight", 800.5],
    )
    .map(([key, value]) => (a: Record<string, unknown>) => ({ ...a, [key]: value })),
  // Bad stableAttributes: unknown key or empty value.
  fc
    .constantFrom<Record<string, unknown>>(
      { class: "btn" },
      { id: "" },
      { "data-testid": 7 },
      { "data-review-id": "a".repeat(257) },
    )
    .map((attrs) => (a: Record<string, unknown>) => ({
      ...a,
      stableAttributes: { ...(a.stableAttributes as object), ...attrs },
    })),
);

/** Stored values that are not Anchor objects at all. */
const nonObjectArb: fc.Arbitrary<unknown> = fc.oneof(
  fc.constantFrom<unknown>(null, undefined, true, 0, 1, "", "not an anchor", []),
  fc.string(),
  fc.integer(),
  fc.array(fc.integer(), { maxLength: 3 }),
);

const invalidAnchorArb: fc.Arbitrary<unknown> = fc.oneof(
  { weight: 4, arbitrary: fc.tuple(anchorArb, mutationArb).map(([a, mutate]) => mutate({ ...a })) },
  { weight: 1, arbitrary: nonObjectArb },
);

type StoredCase = { valid: true; anchor: Anchor } | { valid: false; anchor: unknown };

const storedCaseArb: fc.Arbitrary<StoredCase> = fc.oneof(
  anchorArb.map((anchor): StoredCase => ({ valid: true, anchor })),
  invalidAnchorArb.map((anchor): StoredCase => ({ valid: false, anchor })),
);

const createdAtArb = fc
  .integer({ min: Date.UTC(2025, 0, 1), max: Date.UTC(2027, 0, 1) })
  .map((ms) => new Date(ms).toISOString());

function feedback(
  id: string,
  createdAt: string,
  anchor: unknown,
  title: string,
  pinNumber: number,
): FeedbackDTO {
  return {
    id,
    projectId: "project",
    pageId: "page",
    canonicalUrl: PAGE_URL,
    authorId: "author",
    authorName: "Author",
    title,
    body: `Body of ${id}`,
    category: "Bug",
    status: "Open",
    anchor,
    createdAt,
    resolvedAt: null,
    priority: "None",
    environment: null,
    pinNumber,
    contentVersion: 1,
    editedAt: null,
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("Property 26: invalid stored Anchors become unlocated without data loss", () => {
  it("keeps every Feedback, leaves invalid Anchors unlocated and never resolves them", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.tuple(storedCaseArb, createdAtArb, fc.string({ maxLength: 20 })), {
          maxLength: 12,
        }),
        async (rows) => {
          const cases = rows.map(([c]) => c);
          const list = rows.map(([c, createdAt, title], i) =>
            feedback(`f${i}`, createdAt, c.anchor, title, i + 1),
          );
          const snapshot = structuredClone(list);
          const api: Pick<ApiClient, "listPageFeedback"> = {
            listPageFeedback: () => Promise.resolve({ ok: true, data: list }),
          };
          const resolved: Anchor[] = [];
          const store = createFeedbackStore<Target>({
            api,
            resolve: (anchor) => (resolved.push(anchor), { anchor }),
          });

          store.setPageUrl(PAGE_URL);
          await flush();
          expect(store.loadState.kind).toBe("loaded");

          const items = store.items();
          // Every Feedback is kept, with its data unchanged.
          expect(items).toHaveLength(list.length);
          const byId = new Map(items.map((item) => [item.feedback.id, item]));
          expect(byId.size).toBe(list.length);

          list.forEach((original, i) => {
            const item = byId.get(original.id);
            expect(item).toBeDefined();
            expect(item!.feedback).toEqual(snapshot[i]);
            expect(item!.pinNumber).toBeGreaterThanOrEqual(1);
            const c = cases[i]!;
            if (c.valid) {
              expect(item!.anchor).toEqual(c.anchor);
              expect(item!.target).not.toBeNull();
              expect(store.located.has(original.id)).toBe(true);
            } else {
              // Unlocated: no parsed Anchor, no target and no Pin.
              expect(item!.anchor).toBeNull();
              expect(item!.target).toBeNull();
              expect(store.located.has(original.id)).toBe(false);
            }
          });

          // Pin numbers stay a permutation of 1..n, so invalid Anchors still count.
          expect(items.map((item) => item.pinNumber)).toEqual(list.map((_, i) => i + 1));
          // Only valid Anchors reach the resolver.
          const validAnchors = cases.filter((c) => c.valid).map((c) => c.anchor);
          expect(resolved).toHaveLength(validAnchors.length);
          expect(store.located.size).toBe(validAnchors.length);
          store.destroy();
        },
      ),
      { numRuns: 100 },
    );
  });
});
