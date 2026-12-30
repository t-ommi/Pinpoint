// @vitest-environment node
// Feature: annotation-tools, Property 17: Invalid stored Markup degrades without data loss
//
// For any stored Feedback whose `area`, `group` or one Group_Item is corrupted, the store keeps
// the Feedback with all non-Markup fields, renders the valid parts, and treats a corrupted `area`
// as element Feedback at its Anchor.
//
// Readings applied (task 8.1):
// - an `area` that fails `parseAreaValue` is dropped, and the Primary_Item is element Feedback;
// - a `group` whose outer shape is wrong (not an object, `version` not 1, `items` missing, not an
//   array or empty, extra keys) is dropped whole;
// - otherwise a Group that fails `parseGroupValue` is read item by item: an item with a bad
//   `anchor` stays as an unresolved item, and an item with a bad `area` loses only the Area.
//
// Every valid Anchor resolves, so "renders the valid parts" means every valid item has a target.
//
// **Validates: Requirements 8.2, 16.13**
import {
  parseAnchorValue,
  parseAreaValue,
  parseGroupValue,
  type Anchor,
  type AreaV1,
  type FeedbackDTO,
} from "@pinpoint/shared";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { anchorArb } from "../../shared/test/arbitraries/anchor";
import { areaArb } from "../../shared/test/arbitraries/area";
import { groupArb, groupItemArb } from "../../shared/test/arbitraries/group";
import { createFeedbackStore } from "../src/feedback-store";
import type { ApiClient } from "../src/hosts";

const PAGE_URL = "https://example.test/page";

type Target = { readonly anchor: Anchor };

type Rec = Record<string, unknown>;

const without = (value: Rec, key: string): Rec => {
  const copy = { ...value };
  delete copy[key];
  return copy;
};

// ---------------------------------------------------------------------------------------------
// Corruptions. Each one is checked against its parser in the property, so a generator change that
// makes one valid fails loudly instead of testing nothing.

/** A stored Anchor value that fails `parseAnchorValue`. */
const corruptAnchorArb: fc.Arbitrary<unknown> = fc.oneof(
  fc
    .tuple(anchorArb, fc.constantFrom<unknown>(0, 2, "1", null))
    .map(([a, version]) => ({ ...a, version })),
  fc
    .tuple(anchorArb, fc.constantFrom("tagName", "selector", "relativeX", "stableAttributes"))
    .map(([a, key]) => without({ ...a }, key)),
  anchorArb.map((a) => ({ ...a, extra: "x" })),
  anchorArb.map((a) => ({ ...a, relativeX: 1.5 })),
  fc.constantFrom<unknown>("anchor", 7, true, [], undefined),
);

/** A stored Area value that fails `parseAreaValue`. */
const corruptAreaArb: fc.Arbitrary<unknown> = fc.oneof(
  fc
    .tuple(areaArb, fc.constantFrom<unknown>(0, 2, "1", null))
    .map(([a, version]) => ({ ...a, version })),
  areaArb.map((a) => ({ ...a, extra: true })),
  areaArb.map((a) => ({ ...a, box: [2, a.box[1], a.box[2], a.box[3]] })),
  areaArb.map((a) => ({ ...a, shape: [], arrows: [] })),
  areaArb.map((a) => ({ ...a, arrows: Array.from({ length: 11 }, () => [0, 0, 1, 1]) })),
  fc
    .tuple(areaArb, fc.constantFrom("box", "shape", "arrows"))
    .map(([a, key]) => without({ ...a }, key)),
  fc.constantFrom<unknown>("area", 3, true, []),
);

// ---------------------------------------------------------------------------------------------
// Stored Area of the Primary_Item.

type AreaCase =
  | { kind: "none"; raw: null | undefined }
  | { kind: "valid"; raw: AreaV1 }
  | { kind: "corrupt"; raw: unknown };

const areaCaseArb: fc.Arbitrary<AreaCase> = fc.oneof(
  fc.constantFrom<AreaCase>({ kind: "none", raw: null }, { kind: "none", raw: undefined }),
  areaArb.map((raw): AreaCase => ({ kind: "valid", raw })),
  { weight: 2, arbitrary: corruptAreaArb.map((raw): AreaCase => ({ kind: "corrupt", raw })) },
);

// ---------------------------------------------------------------------------------------------
// Stored Group_Items 2..n.

/** Expected per-item state: the parsed Anchor (null for a bad one) and the kept Area. */
type ItemCase =
  | { kind: "valid"; raw: unknown; anchor: Anchor; area: AreaV1 | null }
  | { kind: "badAnchor"; raw: unknown }
  | { kind: "badArea"; raw: unknown; anchor: Anchor };

const validItemArb: fc.Arbitrary<ItemCase> = groupItemArb.map((item): ItemCase => ({
  kind: "valid",
  raw: { ...item },
  anchor: item.anchor,
  area: item.area,
}));

const corruptItemArb: fc.Arbitrary<ItemCase> = fc.oneof(
  // Bad Anchor with a valid or null Area; or the item is not an object at all.
  fc
    .tuple(corruptAnchorArb, fc.option(areaArb, { nil: null }))
    .map(([anchor, area]): ItemCase => ({ kind: "badAnchor", raw: { anchor, area } })),
  fc
    .constantFrom<unknown>("item", 0, null, [])
    .map((raw): ItemCase => ({ kind: "badAnchor", raw })),
  // Valid Anchor with a corrupted or missing Area.
  fc
    .tuple(anchorArb, corruptAreaArb)
    .map(([anchor, area]): ItemCase => ({ kind: "badArea", raw: { anchor, area }, anchor })),
  anchorArb.map((anchor): ItemCase => ({ kind: "badArea", raw: { anchor }, anchor })),
);

type GroupCase =
  | { kind: "none"; raw: null | undefined }
  | { kind: "valid"; raw: unknown; items: ItemCase[] }
  /** Outer shape wrong: dropped whole. */
  | { kind: "dropped"; raw: unknown }
  /** Outer shape right, at least one item corrupted: read item by item. */
  | { kind: "perItem"; raw: unknown; items: ItemCase[] };

const validGroupArb: fc.Arbitrary<GroupCase> = groupArb.map((g): GroupCase => ({
  kind: "valid",
  raw: { version: 1, items: g.items.map((item) => ({ ...item })) },
  items: g.items.map((item) => ({
    kind: "valid",
    raw: item,
    anchor: item.anchor,
    area: item.area,
  })),
}));

const droppedGroupArb: fc.Arbitrary<GroupCase> = fc
  .tuple(
    groupArb,
    fc.constantFrom(
      "notObject",
      "array",
      "version",
      "noVersion",
      "noItems",
      "emptyItems",
      "itemsNotArray",
      "extraKey",
    ),
    fc.constantFrom<unknown>(0, 2, "1", null),
  )
  .map(([g, how, version]): GroupCase => {
    const items = g.items.map((item) => ({ ...item }));
    const raw: Record<string, unknown> = {
      notObject: "group",
      array: items,
      version: { version, items },
      noVersion: { items },
      noItems: { version: 1 },
      emptyItems: { version: 1, items: [] },
      itemsNotArray: { version: 1, items: { 0: items[0] } },
      extraKey: { version: 1, items, extra: 1 },
    };
    return { kind: "dropped", raw: raw[how] };
  });

const perItemGroupArb: fc.Arbitrary<GroupCase> = fc
  .tuple(
    fc.array(fc.oneof({ weight: 2, arbitrary: validItemArb }, corruptItemArb), { maxLength: 5 }),
    corruptItemArb,
    fc.nat(),
  )
  .map(([rest, corrupt, at]): GroupCase => {
    const items = [...rest];
    items.splice(at % (rest.length + 1), 0, corrupt);
    return { kind: "perItem", raw: { version: 1, items: items.map((i) => i.raw) }, items };
  });

const groupCaseArb: fc.Arbitrary<GroupCase> = fc.oneof(
  fc.constantFrom<GroupCase>({ kind: "none", raw: null }, { kind: "none", raw: undefined }),
  validGroupArb,
  { weight: 2, arbitrary: droppedGroupArb },
  { weight: 3, arbitrary: perItemGroupArb },
);

// ---------------------------------------------------------------------------------------------

type FeedbackCase = {
  anchor: Anchor;
  area: AreaCase;
  group: GroupCase;
  title: string;
  body: string;
  status: FeedbackDTO["status"];
  createdAt: string;
};

const feedbackCaseArb: fc.Arbitrary<FeedbackCase> = fc.record({
  anchor: anchorArb,
  area: areaCaseArb,
  group: groupCaseArb,
  title: fc.string({ maxLength: 20 }),
  body: fc.string({ maxLength: 40 }),
  status: fc.constantFrom<FeedbackDTO["status"]>("Open", "Resolved"),
  createdAt: fc
    .integer({ min: Date.UTC(2025, 0, 1), max: Date.UTC(2027, 0, 1) })
    .map((ms) => new Date(ms).toISOString()),
});

function toDto(id: string, c: FeedbackCase): FeedbackDTO {
  return {
    id,
    projectId: "project",
    pageId: "page",
    canonicalUrl: PAGE_URL,
    authorId: "author",
    authorName: "Author",
    title: c.title,
    body: c.body,
    category: "Bug",
    status: c.status,
    anchor: c.anchor,
    createdAt: c.createdAt,
    resolvedAt: null,
    priority: "None",
    environment: null,
    // Stored Pin number: ids are `f0`, `f1`, ..., so the Page is numbered 1 to n.
    pinNumber: Number(id.slice(1)) + 1,
    contentVersion: 1,
    editedAt: null,
    ...(c.area.raw === undefined ? {} : { area: c.area.raw }),
    ...(c.group.raw === undefined ? {} : { group: c.group.raw }),
    markupVersion: 1,
    markupEditedAt: null,
    canEditMarkup: true,
  };
}

/** The Group_Items the store should keep, in stored order. */
const expectedItems = (group: GroupCase): ItemCase[] =>
  group.kind === "valid" || group.kind === "perItem" ? group.items : [];

/** Content_Anchor targets of a resolved item with Area `area`. */
const contentTargetsOf = (area: AreaV1 | null): Target[] =>
  (area?.contentAnchors ?? []).map((c) => ({ anchor: c.anchor }));

/** Checks that each generated corruption is one the parsers really reject. */
function checkGenerators(c: FeedbackCase): void {
  if (c.area.kind === "corrupt") expect(parseAreaValue(c.area.raw).ok).toBe(false);
  if (c.area.kind === "valid") expect(parseAreaValue(c.area.raw).ok).toBe(true);
  if (c.group.kind === "valid") expect(parseGroupValue(c.group.raw).ok).toBe(true);
  if (c.group.kind === "dropped" || c.group.kind === "perItem")
    expect(parseGroupValue(c.group.raw).ok).toBe(false);
  for (const item of expectedItems(c.group)) {
    const raw = item.raw as Rec | null;
    const isObject = typeof raw === "object" && raw !== null && !Array.isArray(raw);
    if (item.kind === "badAnchor" && isObject) expect(parseAnchorValue(raw.anchor).ok).toBe(false);
    if (item.kind === "badArea") {
      expect(parseAnchorValue(raw!.anchor).ok).toBe(true);
      if (raw!.area !== undefined) expect(parseAreaValue(raw!.area).ok).toBe(false);
    }
  }
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("Property 17: invalid stored Markup degrades without data loss", () => {
  it("keeps every Feedback, renders the valid parts and drops only corrupted Markup", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(feedbackCaseArb, { minLength: 1, maxLength: 4 }), async (cases) => {
        cases.forEach(checkGenerators);
        const list = cases.map((c, i) => toDto(`f${i}`, c));
        const snapshot = structuredClone(list);
        const api: Pick<ApiClient, "listPageFeedback"> = {
          listPageFeedback: () => Promise.resolve({ ok: true, data: list }),
        };
        const store = createFeedbackStore<Target>({
          api,
          resolve: (anchor) => ({ anchor }),
          markup: true,
        });

        store.setPageUrl(PAGE_URL);
        await flush();
        expect(store.loadState.kind).toBe("loaded");

        // Every Feedback is kept, with every field as stored.
        const rows = store.items();
        expect(rows).toHaveLength(list.length);
        expect(rows.map((r) => r.pinNumber).sort((a, b) => a - b)).toEqual(
          list.map((_, i) => i + 1),
        );
        const byId = new Map(rows.map((r) => [r.feedback.id, r]));

        cases.forEach((c, i) => {
          const id = `f${i}`;
          const row = byId.get(id);
          expect(row).toBeDefined();
          expect(row!.feedback).toEqual(snapshot[i]);

          // The Primary_Item renders at its Anchor whatever happened to the Markup.
          const primary: Target = { anchor: c.anchor };
          expect(row!.anchor).toEqual(c.anchor);
          expect(row!.target).toEqual(primary);
          expect(store.located.get(id)).toEqual(primary);

          // A corrupted Area is dropped: the Primary_Item is element Feedback (Req 8.2).
          const area = c.area.kind === "valid" ? c.area.raw : null;
          const items = expectedItems(c.group);
          const state = store.itemsFor(id);
          expect(state).not.toBeNull();
          expect(state).toHaveLength(1 + items.length);
          expect(state![0]).toEqual({
            index: 0,
            anchor: c.anchor,
            area,
            target: primary,
            contentTargets: contentTargetsOf(area),
          });

          // Valid items render; a bad Anchor leaves an unresolved item; a bad Area drops only
          // that Area (Req 16.13).
          items.forEach((item, k) => {
            const s = state![k + 1]!;
            expect(s.index).toBe(k + 1);
            if (item.kind === "badAnchor") {
              expect(s.anchor).toBeNull();
              expect(s.target).toBeNull();
              expect(s.contentTargets.every((t) => t === null)).toBe(true);
            } else {
              const itemArea = item.kind === "valid" ? item.area : null;
              expect(s).toEqual({
                index: k + 1,
                anchor: item.anchor,
                area: itemArea,
                target: { anchor: item.anchor },
                contentTargets: contentTargetsOf(itemArea),
              });
            }
          });

          expect(store.markupFor(id)).toEqual({
            area,
            group: items.flatMap((item) =>
              item.kind === "badAnchor"
                ? []
                : [{ anchor: item.anchor, area: item.kind === "valid" ? item.area : null }],
            ),
          });
        });
        store.destroy();
      }),
      { numRuns: 100 },
    );
  });
});
