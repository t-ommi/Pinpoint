// @vitest-environment node
// FeedbackStore with the `markup` option (annotation-tools Req 8.1, 8.2, 11.4, 16.10, 16.11).
// Targets are plain objects keyed by the Anchor's stable id, so these tests need no DOM.
import { parseAreaValue, type Anchor, type AreaV1, type FeedbackDTO } from "@pinpoint/shared";
import { describe, expect, it } from "vitest";
import { createFeedbackStore, type FeedbackStore } from "../src/feedback-store";

type Target = { id: string };

const URL = "https://example.test/";

const anchor = (id: string): Anchor => ({
  version: 1,
  tagName: "div",
  selector: `#${id}`,
  stableAttributes: { id },
  ariaLabel: null,
  textExcerpt: null,
  relativeX: 0.5,
  relativeY: 0.5,
  viewportWidth: 1280,
  viewportHeight: 800,
});

const area = (...contentIds: string[]): AreaV1 => ({
  version: 1,
  box: [0.1, 0.1, 0.5, 0.5],
  shape: [[0.1, 0.1, 0.6, 0.1, 0.6, 0.6]],
  arrows: [],
  ...(contentIds.length > 0
    ? { contentAnchors: contentIds.map((id) => ({ anchor: anchor(id), box: [0, 0, 0.5, 0.5] })) }
    : {}),
});

function dto(id: string, extra: Partial<FeedbackDTO> = {}): FeedbackDTO {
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
    anchor: anchor(`${id}-primary`),
    createdAt: "2026-01-01T00:00:00.000Z",
    resolvedAt: null,
    priority: "None",
    environment: null,
    // Stored Pin number: the day of the month of `createdAt`, so creation order gives 1, 2, 3.
    pinNumber: Number((extra.createdAt ?? "2026-01-01").slice(8, 10)),
    contentVersion: 1,
    editedAt: null,
    area: null,
    group: null,
    markupVersion: 1,
    markupEditedAt: null,
    canEditMarkup: true,
    ...extra,
  };
}

const group = (...items: { anchor: unknown; area: unknown }[]) => ({ version: 1, items });

const flush = () => new Promise((r) => setTimeout(r, 0));

/** A store over `list` whose resolver finds every stable id in `present`. */
async function loaded(
  list: FeedbackDTO[],
  present: Set<string>,
  markup = true,
): Promise<FeedbackStore<Target>> {
  const store = createFeedbackStore<Target>({
    api: { listPageFeedback: () => Promise.resolve({ ok: true, data: list }) },
    resolve: (a) => {
      const id = a.stableAttributes.id ?? "";
      return present.has(id) ? { id } : null;
    },
    ...(markup ? { markup: true } : {}),
  });
  store.setPageUrl(URL);
  await flush();
  return store;
}

const targetIds = (store: FeedbackStore<Target>, id: string) =>
  store.itemsFor(id)?.map((item) => item.target?.id ?? null);

describe("FeedbackStore markup fixtures", () => {
  it("are valid Areas", () => {
    expect(parseAreaValue(area()).ok).toBe(true);
    expect(parseAreaValue(area("c1", "c2")).ok).toBe(true);
  });
});

describe("FeedbackStore without the markup option", () => {
  it("ignores area and group, as the mvp store did (Req 11.3)", async () => {
    const f = dto("f", {
      area: area(),
      group: group({ anchor: anchor("g1"), area: null }),
    });
    const store = await loaded([f], new Set(["g1"]), false);
    expect(store.located.has("f")).toBe(false);
    expect(store.markupFor("f")).toEqual({ area: null, group: [] });
    expect(store.itemsFor("f")).toEqual([
      { index: 0, anchor: anchor("f-primary"), area: null, target: null, contentTargets: [] },
    ]);
  });
});

describe("FeedbackStore with the markup option", () => {
  it("treats Feedback without new fields as element Feedback (Req 11.4)", async () => {
    const { area: _a, group: _g, ...legacy } = dto("f");
    const store = await loaded([legacy], new Set(["f-primary"]));
    expect(store.located.get("f")).toEqual({ id: "f-primary" });
    expect(store.markupFor("f")).toEqual({ area: null, group: [] });
    expect(store.itemsFor("f")).toHaveLength(1);
  });

  it("parses Area and Group and resolves each Group_Item on its own (Req 16.10)", async () => {
    const f = dto("f", {
      area: area(),
      group: group({ anchor: anchor("g1"), area: area() }, { anchor: anchor("g2"), area: null }),
    });
    const store = await loaded([f], new Set(["f-primary", "g2"]));
    expect(store.markupFor("f")).toEqual({
      area: area(),
      group: [
        { anchor: anchor("g1"), area: area() },
        { anchor: anchor("g2"), area: null },
      ],
    });
    expect(store.itemsFor("f")?.map((i) => [i.index, i.area !== null])).toEqual([
      [0, true],
      [1, true],
      [2, false],
    ]);
    expect(targetIds(store, "f")).toEqual(["f-primary", null, "g2"]);
    expect(store.located.get("f")).toEqual({ id: "f-primary" });
    expect(store.itemsFor("missing")).toBeNull();
    expect(store.markupFor("missing")).toBeNull();
  });

  it("locates a Group at its first resolved item and is unlocated only when none resolve (Req 16.11)", async () => {
    const some = dto("some", {
      group: group({ anchor: anchor("g1"), area: null }, { anchor: anchor("g2"), area: null }),
    });
    const none = dto("none", { group: group({ anchor: anchor("x1"), area: null }) });
    const store = await loaded([some, none], new Set(["g2"]));
    expect(store.located.get("some")).toEqual({ id: "g2" });
    expect(store.items().find((i) => i.feedback.id === "some")?.target).toEqual({ id: "g2" });
    expect(store.located.has("none")).toBe(false);
    expect(targetIds(store, "none")).toEqual([null, null]);
  });

  it("drops an invalid Area and renders element Feedback at the Anchor (Req 8.2)", async () => {
    const f = dto("f", { area: { version: 1, box: [0, 0, 0, 0], shape: [], arrows: [] } });
    const store = await loaded([f], new Set(["f-primary"]));
    expect(store.markupFor("f")).toEqual({ area: null, group: [] });
    expect(store.itemsFor("f")?.[0]).toMatchObject({ area: null, target: { id: "f-primary" } });
    expect(store.items()[0]?.feedback).toBe(f);
  });

  it("keeps the valid Group_Items when one item is corrupted", async () => {
    const f = dto("f", {
      group: group(
        { anchor: { version: 9 }, area: area() },
        { anchor: anchor("g2"), area: { version: 1, box: "bad" } },
        { anchor: anchor("g3"), area: area() },
      ),
    });
    const store = await loaded([f], new Set(["f-primary", "g2", "g3"]));
    // Item 1 has a corrupted Anchor: kept as an unresolved item. Item 2 lost only its Area.
    expect(store.itemsFor("f")?.map((i) => [i.anchor !== null, i.area !== null])).toEqual([
      [true, false],
      [false, true],
      [true, false],
      [true, true],
    ]);
    expect(targetIds(store, "f")).toEqual(["f-primary", null, "g2", "g3"]);
    expect(store.markupFor("f")?.group).toEqual([
      { anchor: anchor("g2"), area: null },
      { anchor: anchor("g3"), area: area() },
    ]);
  });

  it("drops a Group whose structure is invalid and renders the Primary_Item", async () => {
    const bad = [
      { version: 2, items: [{ anchor: anchor("g1"), area: null }] },
      { version: 1, items: [] },
      { version: 1, items: [{ anchor: anchor("g1"), area: null }], extra: true },
      "not a group",
    ];
    const list = bad.map((g, i) => dto(`f${i}`, { group: g }));
    const store = await loaded(list, new Set(["g1"]));
    for (const f of list) {
      expect(store.itemsFor(f.id)).toHaveLength(1);
      expect(store.markupFor(f.id)?.group).toEqual([]);
      expect(store.located.has(f.id)).toBe(false);
    }
    expect(store.items()).toHaveLength(list.length);
  });

  it("resolves Content_Anchors only while the Reference element resolves", async () => {
    const f = dto("f", {
      area: area("c1", "c2"),
      group: group({ anchor: anchor("g1"), area: area("c3") }),
    });
    const store = await loaded([f], new Set(["f-primary", "c2", "c3"]));
    const items = store.itemsFor("f")!;
    expect(items[0]?.contentTargets).toEqual([null, { id: "c2" }]);
    // g1 is missing, so its Content_Anchor is not looked up.
    expect(items[1]?.contentTargets).toEqual([null]);
  });

  it("reresolve retries items and Content_Anchors and drops detached targets", async () => {
    const present = new Set(["f-primary", "c1"]);
    const f = dto("f", {
      area: area("c1"),
      group: group({ anchor: anchor("g1"), area: null }),
    });
    const store = await loaded([f], present);
    let changes = 0;
    store.subscribe(() => changes++);
    const located = store.located;

    expect(store.reresolve(() => false)).toBe(false);
    expect(changes).toBe(0);

    // Only a Group_Item appears: located is unchanged, but the item state changed.
    present.add("g1");
    expect(store.reresolve(() => false)).toBe(true);
    expect(targetIds(store, "f")).toEqual(["f-primary", "g1"]);
    expect(store.located.get("f")).toBe(located.get("f"));
    expect(changes).toBe(1);

    // The Content_Anchor element is detached and gone.
    present.delete("c1");
    expect(store.reresolve((t) => t.id === "c1")).toBe(true);
    expect(store.itemsFor("f")?.[0]?.contentTargets).toEqual([null]);

    // The Primary_Item is detached: located moves to the next resolved item.
    present.delete("f-primary");
    expect(store.reresolve((t) => t.id === "f-primary")).toBe(true);
    expect(store.located.get("f")).toEqual({ id: "g1" });
    expect(store.items()[0]?.target).toEqual({ id: "g1" });

    // The last item goes: the Feedback is unlocated.
    present.delete("g1");
    expect(store.reresolve((t) => t.id === "g1")).toBe(true);
    expect(store.located.has("f")).toBe(false);
  });

  it("applyMarkup replaces the Markup, resolves again and keeps the Pin number", async () => {
    const first = dto("a", { createdAt: "2026-01-01T00:00:00.000Z" });
    const second = dto("b", { createdAt: "2026-01-02T00:00:00.000Z", area: area() });
    const store = await loaded([second, first], new Set(["b-primary", "g1"]));
    let changes = 0;
    store.subscribe(() => changes++);

    const edited = dto("b", {
      createdAt: "2026-01-02T00:00:00.000Z",
      anchor: anchor("missing"),
      area: null,
      group: group({ anchor: anchor("g1"), area: area() }),
      markupVersion: 2,
      markupEditedAt: "2026-01-03T00:00:00.000Z",
    });
    expect(store.applyMarkup(edited)).toBe(true);
    expect(changes).toBe(1);
    expect(store.markupFor("b")).toEqual({
      area: null,
      group: [{ anchor: anchor("g1"), area: area() }],
    });
    expect(targetIds(store, "b")).toEqual([null, "g1"]);
    expect(store.located.get("b")).toEqual({ id: "g1" });
    const item = store.items().find((i) => i.feedback.id === "b")!;
    expect(item.pinNumber).toBe(2);
    expect(item.feedback).toBe(edited);
    expect(store.applyMarkup(dto("zzz"))).toBe(false);
  });

  it("update keeps the parsed Markup and item targets", async () => {
    const f = dto("f", { area: area(), group: group({ anchor: anchor("g1"), area: null }) });
    const store = await loaded([f], new Set(["f-primary", "g1"]));
    const before = store.itemsFor("f");
    expect(store.update({ ...f, status: "Resolved", area: null, group: null })).toBe(true);
    expect(store.items()[0]?.feedback.status).toBe("Resolved");
    expect(store.itemsFor("f")).toEqual(before);
    expect(store.markupFor("f")?.area).toEqual(area());
  });
});

describe("FeedbackStore Reference fallback through Content_Anchors (Req 19.4)", () => {
  function storeWith(list: FeedbackDTO[], present: Set<string>) {
    const calls: { reference: string; contents: string[] }[] = [];
    const store = createFeedbackStore<Target>({
      api: { listPageFeedback: () => Promise.resolve({ ok: true, data: list }) },
      resolve: (a) => {
        const id = a.stableAttributes.id ?? "";
        return present.has(id) ? { id } : null;
      },
      resolveReference: (a, contents) => {
        const reference = a.stableAttributes.id ?? "";
        calls.push({ reference, contents: contents.map((c) => c.id) });
        return present.has(`${reference}:moved`) ? { id: `${reference}:moved` } : null;
      },
      markup: true,
    });
    store.setPageUrl(URL);
    return { store, calls };
  }

  it("locates an unresolved Reference through its resolved Content_Anchors", async () => {
    const f = dto("f", { area: area("c1", "c2") });
    const { store, calls } = storeWith([f], new Set(["c2", "f-primary:moved"]));
    await flush();
    expect(calls).toEqual([{ reference: "f-primary", contents: ["c2"] }]);
    expect(store.located.get("f")).toEqual({ id: "f-primary:moved" });
    expect(store.itemsFor("f")?.[0]?.contentTargets).toEqual([null, { id: "c2" }]);
  });

  it("is not asked when the Reference resolves or no Content_Anchor does", async () => {
    const resolved = dto("a", { area: area("c1") });
    const noContent = dto("b", { area: area("c9"), createdAt: "2026-01-02T00:00:00.000Z" });
    const plain = dto("c", { area: area(), createdAt: "2026-01-03T00:00:00.000Z" });
    const { store, calls } = storeWith([resolved, noContent, plain], new Set(["a-primary", "c1"]));
    await flush();
    expect(calls).toEqual([]);
    expect(store.located.get("a")).toEqual({ id: "a-primary" });
    expect(store.located.has("b")).toBe(false);
    expect(store.located.has("c")).toBe(false);
  });

  it("stays unlocated when the fallback refuses, and reresolve retries it", async () => {
    const f = dto("f", { area: area("c1") });
    const present = new Set(["c1"]);
    const { store } = storeWith([f], present);
    await flush();
    expect(store.located.has("f")).toBe(false);
    expect(targetIds(store, "f")).toEqual([null]);
    present.add("f-primary:moved");
    expect(store.reresolve(() => false)).toBe(true);
    expect(store.located.get("f")).toEqual({ id: "f-primary:moved" });
    expect(store.reresolve(() => false)).toBe(false);
  });
});
