// @vitest-environment node
// Feature: annotation-tools, Property 16: Group items resolve independently
// **Validates: Requirements 16.10, 16.11**
//
// For any Group_Feedback and any assignment of resolvable and unresolvable item Anchors, each
// resolvable item gets a Pin, each unresolvable item is reported unlocated, and the Feedback is in
// `located` if and only if at least one item resolved.
//
// The resolver finds exactly the Anchors whose printed form is in a generated set `present`, so
// the assignment is a per-item choice (items with equal Anchors share it). The independent model
// says: item i resolves iff its Anchor is in `present`; `located` and `items().target` hold the
// target of the first resolved item, and the Feedback is absent from `located` iff none resolved.
// A second assignment is then applied through `reresolve`, with `isDetached` true for targets
// whose Anchor left `present`, and the same model must hold for it.
import {
  printAnchor,
  type Anchor,
  type AreaV1,
  type FeedbackDTO,
  type GroupV1,
} from "@pinpoint/shared";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { anchorArb } from "../../shared/test/arbitraries/anchor";
import { areaArb } from "../../shared/test/arbitraries/area";
import { groupArb } from "../../shared/test/arbitraries/group";
import { createFeedbackStore, type FeedbackStore } from "../src/feedback-store";

type Target = { readonly key: string };

const URL = "https://example.test/";

const keyOf = (anchor: Anchor): string => printAnchor(anchor);

type Case = {
  readonly anchor: Anchor;
  readonly area: AreaV1 | null;
  readonly group: GroupV1;
  /** One choice per item (Primary_Item first) for the load and for the later `reresolve`. */
  readonly first: readonly boolean[];
  readonly second: readonly boolean[];
};

const caseArb: fc.Arbitrary<Case> = fc
  .record({
    anchor: anchorArb,
    area: fc.option(areaArb, { nil: null }),
    group: groupArb,
  })
  .chain((base) => {
    const n = base.group.items.length + 1;
    const choices = fc.array(fc.boolean(), { minLength: n, maxLength: n });
    return fc.record({ first: choices, second: choices }).map((c) => ({ ...base, ...c }));
  });

function dto(id: string, c: Case, createdAt: string): FeedbackDTO {
  return {
    id,
    projectId: "p",
    pageId: "page",
    canonicalUrl: URL,
    authorId: "u",
    authorName: "U",
    title: `Title ${id}`,
    body: "Body",
    category: "Bug",
    status: "Open",
    anchor: c.anchor,
    createdAt,
    resolvedAt: null,
    priority: "None",
    environment: null,
    pinNumber: 1,
    contentVersion: 1,
    editedAt: null,
    area: c.area,
    group: c.group,
    markupVersion: 1,
    markupEditedAt: null,
    canEditMarkup: true,
  };
}

/** The item Anchors of a case in store order: the Primary_Item, then the stored Group order. */
const itemAnchors = (c: Case): Anchor[] => [c.anchor, ...c.group.items.map((i) => i.anchor)];

/** The Anchor keys the resolver finds under one assignment of every case. */
function presentFor(cases: readonly Case[], pick: (c: Case) => readonly boolean[]): Set<string> {
  const present = new Set<string>();
  for (const c of cases) {
    itemAnchors(c).forEach((a, i) => {
      if (pick(c)[i] === true) present.add(keyOf(a));
    });
  }
  return present;
}

const flush = () => new Promise((r) => setTimeout(r, 0));

/** Checks the store against the model for one Feedback under the resolvable set `present`. */
function checkModel(
  store: FeedbackStore<Target>,
  id: string,
  c: Case,
  present: ReadonlySet<string>,
  targets: ReadonlyMap<string, Target>,
): void {
  const anchors = itemAnchors(c);
  const expected = anchors.map((a) => (present.has(keyOf(a)) ? targets.get(keyOf(a))! : null));
  const items = store.itemsFor(id);
  expect(items).not.toBeNull();
  // One item per Group_Item, Primary_Item first, in stored order.
  expect(items!.map((i) => i.index)).toEqual(anchors.map((_, i) => i));
  expect(items!.map((i) => (i.anchor === null ? null : keyOf(i.anchor)))).toEqual(
    anchors.map(keyOf),
  );
  // Each resolvable item has its own target (its Pin); each unresolvable one is unlocated.
  items!.forEach((item, i) => expect(item.target).toBe(expected[i]));

  const first = expected.find((t) => t !== null) ?? null;
  if (first === null) {
    expect(store.located.has(id)).toBe(false);
  } else {
    expect(store.located.get(id)).toBe(first);
  }
  const listed = store.items().find((i) => i.feedback.id === id);
  expect(listed).toBeDefined();
  expect(listed!.target).toBe(first);
}

describe("Property 16: Group items resolve independently", () => {
  it("resolves each item on its own and locates the Feedback iff one item resolves", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(caseArb, { minLength: 1, maxLength: 3 }), async (cases) => {
        // One shared target object per Anchor key, so identity checks are exact.
        const targets = new Map<string, Target>();
        for (const c of cases) {
          for (const a of itemAnchors(c)) targets.set(keyOf(a), { key: keyOf(a) });
        }
        let present = presentFor(cases, (c) => c.first);
        const ids = cases.map((_, i) => `f${i}`);
        const list = cases.map((c, i) => dto(ids[i]!, c, `2026-01-0${i + 1}T00:00:00.000Z`));

        const store = createFeedbackStore<Target>({
          api: { listPageFeedback: () => Promise.resolve({ ok: true, data: list }) },
          resolve: (anchor) => {
            const key = keyOf(anchor);
            return present.has(key) ? (targets.get(key) ?? { key }) : null;
          },
          markup: true,
        });
        store.setPageUrl(URL);
        await flush();
        expect(store.loadState.kind).toBe("loaded");

        cases.forEach((c, i) => checkModel(store, ids[i]!, c, present, targets));

        // A second assignment: targets whose Anchor left `present` are detached.
        present = presentFor(cases, (c) => c.second);
        const now = present;
        store.reresolve((t) => !now.has(t.key));
        cases.forEach((c, i) => checkModel(store, ids[i]!, c, now, targets));

        store.destroy();
      }),
      { numRuns: 100 },
    );
  });
});
