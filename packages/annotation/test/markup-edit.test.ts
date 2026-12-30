// annotation-tools task 9.3: the MarkupEditFlow (Req 17.1 to 17.8, 17.12, 19.8; design
// "MarkupEditFlow and ConflictDialog"). The FeedbackStore, ReviewModeController, ToolController,
// MarkupDraft, AreaBuilder and Notice are the real code; the ApiClient, the PanelHost member, the
// hide and show hooks and the ConflictDialog port are what the integration supplies, recorded
// here. jsdom has no layout, so the element boxes are supplied by the test.
import type { Anchor, AreaV1, FeedbackDTO } from "@pinpoint/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isUnlocated, resolveAnchor } from "../src/anchor-resolver";
import { createFeedbackStore, type FeedbackStore } from "../src/feedback-store";
import type { ApiResult, MarkupPatch } from "../src/hosts";
import { createMarkupEditFlow, EDIT_TEXT, type MarkupEditFlow } from "../src/markup-edit";
import { createNotice, type Notice } from "../src/notice";
import { createMarkupDraft, FLOW, type MarkupDraft } from "../src/paint/markup-draft";
import type { MarkupConflictRequest } from "../src/reattach";
import { createReviewModeController, type ReviewModeController } from "../src/review-mode";
import { createToolController, type ToolController } from "../src/tools/tool-controller";
import { createUiRoot, isInsideUiRoot, type UiRoot } from "../src/ui-root";

const PAGE_URL = "https://example.test/";
const settle = () => new Promise((r) => setTimeout(r, 0));

/** A painted shape and one Arrow on #card (300 by 200 px at 50, 150). */
const AREA: AreaV1 = {
  version: 1,
  box: [0.1, 0.2, 0.7, 0.4],
  shape: [[0.1, 0.2, 0.6, 0.2, 0.6, 0.5, 0.1, 0.5]],
  arrows: [[0.2, 0.6, 0.8, 0.6]],
};
const ARROWS_ONLY: AreaV1 = {
  version: 1,
  box: [0.2, 0.6, 0.6, 0.01],
  shape: [],
  arrows: [[0.2, 0.6, 0.8, 0.6]],
};

function anchorFor(id: string, tagName = "button"): Anchor {
  return {
    version: 1,
    tagName,
    selector: `#${id}`,
    stableAttributes: { id },
    ariaLabel: null,
    textExcerpt: null,
    relativeX: 0.5,
    relativeY: 0.5,
    viewportWidth: 1280,
    viewportHeight: 800,
  };
}

function dto(id: string, extra: Partial<FeedbackDTO> = {}): FeedbackDTO {
  return {
    id,
    projectId: "p",
    pageId: "page",
    canonicalUrl: PAGE_URL,
    authorId: "u",
    authorName: "U",
    title: `Title ${id}`,
    body: "Body",
    category: "Other",
    status: "Open",
    anchor: anchorFor("card", "div"),
    createdAt: "2026-01-01T00:00:00.000Z",
    resolvedAt: null,
    priority: "None",
    environment: null,
    pinNumber: 1,
    contentVersion: 1,
    editedAt: null,
    area: AREA,
    group: null,
    markupVersion: 3,
    markupEditedAt: null,
    canEditMarkup: true,
    ...extra,
  };
}

/** Group_Feedback: item 1 is the Area on #card, item 2 the element #b, item 3 unresolved. */
const groupFeedback = () =>
  dto("g", {
    group: {
      version: 1,
      items: [
        { anchor: anchorFor("b"), area: null },
        { anchor: anchorFor("gone"), area: ARROWS_ONLY },
      ],
    },
    markupVersion: 7,
  });

type Box = { left: number; top: number; width: number; height: number };

function place(node: Element, b: Box): void {
  node.getBoundingClientRect = () =>
    ({
      ...b,
      x: b.left,
      y: b.top,
      right: b.left + b.width,
      bottom: b.top + b.height,
      toJSON: () => b,
    }) as DOMRect;
}

let ui: UiRoot;
let notice: Notice;
let reviewMode: ReviewModeController;
let store: FeedbackStore<Element>;
let draft: MarkupDraft;
let flow: MarkupEditFlow;
let tools: ToolController;
let patchCalls: [string, MarkupPatch][];
let conflicts: MarkupConflictRequest[];
let hooks: string[];
let edited: string[];
let respond: (id: string, patch: MarkupPatch) => Promise<ApiResult<FeedbackDTO>>;
let list: FeedbackDTO[];
const $ = (id: string) => document.getElementById(id)!;

function applied(base: FeedbackDTO, patch: MarkupPatch): FeedbackDTO {
  return {
    ...base,
    anchor: patch.anchor,
    area: patch.area,
    group: patch.group ?? null,
    markupVersion: patch.expectedMarkupVersion + 1,
    markupEditedAt: "2026-02-01T00:00:00.000Z",
  };
}

async function setup(feedback: FeedbackDTO[], { patchMarkup = true } = {}) {
  list = feedback;
  ui = createUiRoot(document);
  notice = createNotice(ui);
  draft = createMarkupDraft((node) => node.getBoundingClientRect());
  const isExcluded = (node: Node) => isInsideUiRoot(ui, node);
  store = createFeedbackStore({
    api: { listPageFeedback: () => Promise.resolve({ ok: true, data: list }) },
    resolve: (anchor) => {
      const found = resolveAnchor(anchor, document, isExcluded);
      return isUnlocated(found) ? null : found;
    },
    markup: true,
  });
  reviewMode = createReviewModeController({
    ui,
    hooks: { onEscape: () => tools.onEscape() },
    onChange: (state) => {
      flow.sync();
      tools.setMode(state);
    },
  });
  flow = createMarkupEditFlow({
    ui,
    api: patchMarkup
      ? {
          patchMarkup: (id, patch) => {
            patchCalls.push([id, patch]);
            return respond(id, patch);
          },
        }
      : {},
    panel: { notifyMarkupEdited: (id) => void edited.push(id) },
    store,
    reviewMode,
    draft,
    notice,
    isExcluded,
    hide: (id) => void hooks.push(`hide:${id}`),
    show: (id) => void hooks.push(`show:${id}`),
    setTool: (tool) => void tools.setTool(tool),
    conflict: { show: (request) => void conflicts.push(request) },
  });
  tools = createToolController({ ui, draft, edit: flow, onDone: flow.onDone });
  store.setPageUrl(PAGE_URL);
  await settle();
}

const feedbackOf = (id: string) => store.items().find((i) => i.feedback.id === id)!.feedback;

beforeEach(() => {
  document.body.innerHTML = `
    <button id="a">A</button><button id="b">B</button><button id="c">C</button>
    <div id="card">Card</div>`;
  place(document.documentElement, { left: 0, top: 0, width: 1000, height: 3000 });
  place(document.body, { left: 0, top: 0, width: 1000, height: 3000 });
  place($("b"), { left: 400, top: 20, width: 100, height: 40 });
  place($("c"), { left: 600, top: 20, width: 100, height: 40 });
  place($("card"), { left: 50, top: 150, width: 300, height: 200 });
  patchCalls = [];
  conflicts = [];
  hooks = [];
  edited = [];
  respond = (id, patch) =>
    Promise.resolve({
      ok: true,
      data: applied(
        list.find((f) => f.id === id)!,
        patch,
      ),
    });
});

function teardown() {
  tools.destroy();
  flow.destroy();
  reviewMode.destroy();
  store.destroy();
  notice.destroy();
  ui.remove();
}

afterEach(() => {
  teardown();
  document.body.replaceChildren();
});

const near = (values: number[]) => values.map((v) => expect.closeTo(v, 6));

describe("entry (Req 17.1, 17.12)", () => {
  it("is offered only with canEditMarkup, a located item and patchMarkup", async () => {
    await setup([
      dto("e"),
      dto("n", { canEditMarkup: false }),
      dto("u", { anchor: anchorFor("gone") }),
    ]);
    expect(flow.canEdit("e")).toBe(true);
    expect(flow.canEdit("n")).toBe(false);
    expect(flow.canEdit("u")).toBe(false);
    expect(flow.start("n")).toBe(false);
    expect(flow.start("u")).toBe(false);
    expect(reviewMode.state.kind).toBe("off");
    teardown();

    await setup([dto("e")], { patchMarkup: false });
    expect(flow.canEdit("e")).toBe(false);
    expect(flow.start("e")).toBe(false);
  });
});

describe("start (Req 17.2, 17.3)", () => {
  it("hides the stored Markup, loads it as base and Arrows and activates the Area_Tool", async () => {
    await setup([dto("e")]);
    expect(flow.start("e")).toBe(true);
    expect(reviewMode.state).toEqual({ kind: "editMarkup", feedbackId: "e" });
    expect(hooks).toEqual(["hide:e"]);
    expect(flow.feedbackId).toBe("e");
    expect(tools.state.tool).toBe("area");

    const base = draft.base()!;
    expect(base.host).toBe($("card"));
    expect(base.polygons[0]).toEqual(near([30, 40, 180, 40, 180, 100, 30, 100]));
    const [arrow] = draft.arrows();
    expect(arrow!.host).toBe($("card"));
    expect([arrow!.sx, arrow!.sy, arrow!.ex, arrow!.ey]).toEqual(near([60, 120, 240, 120]));
    expect([...arrow!.layers]).toEqual([FLOW]);
    // Undo covers only changes made in this edit.
    expect(draft.canUndo()).toBe(false);
    expect(draft.clearShape()).toBe(true);
    expect(draft.undo()).toBe(true);
    expect(draft.undo()).toBe(false);
    expect(draft.base()).toBe(base);
  });

  it("activates the Arrow_Tool for Arrows only and the Element_Tool for element Feedback", async () => {
    await setup([dto("r", { area: ARROWS_ONLY }), dto("x", { area: null })]);
    flow.start("r");
    expect(tools.state.tool).toBe("arrow");
    expect(draft.base()).toBeNull();
    expect(draft.arrows()).toHaveLength(1);
    flow.cancel();
    flow.start("x");
    expect(tools.state.tool).toBe("element");
    expect(draft.isEmpty()).toBe(true);
  });
});

describe("save (Req 17.6, 19.8)", () => {
  it("rebuilds the Markup and sends one patchMarkup with group: null and the version", async () => {
    await setup([dto("e")]);
    flow.start("e");
    expect(
      draft.addStroke({ host: $("card"), points: [20, 150, 120, 150], brush: 24, layers: [FLOW] }),
    ).toBe("added");
    const outcome = await flow.save();

    expect(outcome).toBe("saved");
    expect(patchCalls).toHaveLength(1);
    const [id, patch] = patchCalls[0]!;
    expect(id).toBe("e");
    expect(patch.anchor.selector).toBe("div#card");
    expect(patch.area!.arrows).toHaveLength(1);
    expect(patch.area!.shape.length).toBeGreaterThan(0);
    expect(patch.group).toBeNull();
    expect(patch.expectedMarkupVersion).toBe(3);

    expect(feedbackOf("e").markupVersion).toBe(4);
    expect(store.markupFor("e")!.area).toEqual(patch.area);
    expect(edited).toEqual(["e"]);
    expect(hooks).toEqual(["hide:e", "show:e"]);
    expect(reviewMode.state).toEqual({ kind: "select" });
    expect(flow.isOpen).toBe(false);
    expect(draft.isEmpty()).toBe(true);
    expect(notice.element.textContent).toBe(EDIT_TEXT.saved);
  });

  it("replaces the Markup with a selected element (Req 17.4)", async () => {
    await setup([dto("e")]);
    flow.start("e");
    expect(flow.select($("c"), 650, 40)).toBe(true);
    expect(draft.isEmpty()).toBe(true);
    expect(flow.items.map((i) => i.kind)).toEqual(["element"]);
    await flow.save();
    expect(patchCalls).toHaveLength(1);
    const patch = patchCalls[0]![1];
    expect(patch.anchor.selector).toBe("button#c");
    expect(patch.area).toBeNull();
    expect(patch.group).toBeNull();
  });

  it("keeps the draft open with the message when the request fails (Req 17.8)", async () => {
    await setup([dto("e")]);
    respond = () => Promise.resolve({ ok: false, kind: "server", message: "Server error." });
    flow.start("e");
    expect(await flow.save()).toBe("failed");
    expect(flow.isOpen).toBe(true);
    expect(reviewMode.state).toEqual({ kind: "editMarkup", feedbackId: "e" });
    expect(draft.base()).not.toBeNull();
    expect(hooks).toEqual(["hide:e"]);
    expect(notice.element.getAttribute("data-tone")).toBe("error");
    expect(notice.element.textContent).toBe(EDIT_TEXT.failed("Server error."));
    expect(store.markupFor("e")!.area).toEqual(AREA);

    // Retrying sends the same edit again.
    respond = (id, patch) =>
      Promise.resolve({
        ok: true,
        data: applied(
          list.find((f) => f.id === id)!,
          patch,
        ),
      });
    expect(await flow.save()).toBe("saved");
    expect(patchCalls).toHaveLength(2);
  });

  it("opens the ConflictDialog on a 409; Keep mine resends with the newer version", async () => {
    await setup([dto("e")]);
    respond = () =>
      Promise.resolve({
        ok: false,
        kind: "conflict",
        message: "Someone else changed this markup.",
        current: dto("e", { markupVersion: 5, area: null }),
      });
    flow.start("e");
    expect(await flow.save()).toBe("conflict");
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]!.patch).toEqual(patchCalls[0]![1]);
    expect(flow.isOpen).toBe(true);

    respond = (id, patch) =>
      Promise.resolve({
        ok: true,
        data: applied(
          list.find((f) => f.id === id)!,
          patch,
        ),
      });
    conflicts[0]!.keepMine();
    expect(patchCalls).toHaveLength(2);
    expect(patchCalls[1]![1]).toEqual({ ...patchCalls[0]![1], expectedMarkupVersion: 5 });
    await settle();
    expect(flow.isOpen).toBe(false);
    expect(feedbackOf("e").markupVersion).toBe(6);
  });
});

describe("cancel (Req 17.7)", () => {
  it("Escape discards the draft, sends nothing and shows the stored Markup again", async () => {
    await setup([dto("e")]);
    flow.start("e");
    draft.addStroke({ host: $("card"), points: [20, 150, 120, 150], brush: 24, layers: [FLOW] });
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    expect(flow.isOpen).toBe(false);
    expect(patchCalls).toEqual([]);
    expect(hooks).toEqual(["hide:e", "show:e"]);
    expect(draft.isEmpty()).toBe(true);
    expect(reviewMode.state).toEqual({ kind: "select" });
    expect(store.markupFor("e")!.area).toEqual(AREA);
  });

  it("Review_Mode off ends the edit without a request", async () => {
    await setup([dto("e")]);
    flow.start("e");
    reviewMode.disable();
    expect(flow.isOpen).toBe(false);
    expect(hooks).toEqual(["hide:e", "show:e"]);
    expect(patchCalls).toEqual([]);
  });
});

describe("Group_Items (Req 17.5)", () => {
  it("lists every item, keeps the unresolved one as stored and refuses to edit it", async () => {
    await setup([groupFeedback()]);
    flow.start("g");
    expect(flow.items.map((i) => i.kind)).toEqual(["area", "element", "unlocated"]);
    expect(flow.current).toBe(0);
    expect(flow.editItem(2)).toBe(false);
    expect(notice.element.textContent).toBe(EDIT_TEXT.itemUnlocated);

    await flow.save();
    const patch = patchCalls[0]![1];
    expect(patch.anchor.selector).toBe("div#card");
    expect(patch.expectedMarkupVersion).toBe(7);
    expect(patch.group!.items).toEqual([
      { anchor: anchorFor("b"), area: null },
      { anchor: anchorFor("gone"), area: ARROWS_ONLY },
    ]);
  });

  it("promotes item 2 when the Primary_Item is removed and saves one item with group: null", async () => {
    await setup([groupFeedback()]);
    flow.start("g");
    expect(flow.remove(0)).toBe(true);
    expect(flow.current).toBeNull();
    expect(draft.isEmpty()).toBe(true);
    expect(flow.items.map((i) => i.kind)).toEqual(["element", "unlocated"]);
    expect(flow.remove(1)).toBe(true);
    expect(flow.remove(0)).toBe(false);
    expect(notice.element.textContent).toBe(EDIT_TEXT.lastItem);

    await flow.save();
    expect(patchCalls).toHaveLength(1);
    expect(patchCalls[0]![1]).toEqual({
      anchor: anchorFor("b"),
      area: null,
      group: null,
      expectedMarkupVersion: 7,
    });
  });

  it("Done returns the item to the list, and Markup painted with no item open becomes a new item", async () => {
    await setup([groupFeedback()]);
    flow.start("g");
    expect(tools.done()).toBe(true);
    expect(flow.current).toBeNull();
    expect(flow.items[0]!.kind).toBe("area");

    tools.setTool("arrow");
    draft.addArrow({ host: $("card"), sx: 10, sy: 10, ex: 100, ey: 10, layers: [FLOW] });
    expect(tools.done()).toBe(true);
    expect(flow.items.map((i) => i.kind)).toEqual(["area", "element", "unlocated", "arrow"]);
    expect(draft.isEmpty()).toBe(true);

    await flow.save();
    const patch = patchCalls[0]![1];
    expect(patch.group!.items).toHaveLength(3);
    expect(patch.group!.items[2]!.anchor.selector).toBe("div#card");
    expect(patch.group!.items[2]!.area!.arrows).toHaveLength(1);
    expect(patch.group!.items[2]!.area!.shape).toEqual([]);
  });
});
