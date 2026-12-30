// annotation-tools task 9.2: the reattach flow with Markup (Req 10.1 to 10.4, 16.12; design
// "Reattach flow changes"). The FeedbackStore, ReviewModeController, ToolController, MarkupDraft,
// AreaBuilder and Notice are the real code; the ApiClient and the ConflictDialog port are the
// Host_Interface and port the integration supplies, recorded here. jsdom has no layout, so the
// element boxes the AreaBuilder reads are supplied by the test.
import type { Anchor, AreaV1, FeedbackDTO } from "@pinpoint/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isUnlocated, resolveAnchor } from "../src/anchor-resolver";
import { createFeedbackStore, type FeedbackStore } from "../src/feedback-store";
import type { ApiClient, ApiResult, MarkupPatch } from "../src/hosts";
import { createNotice, type Notice } from "../src/notice";
import { createMarkupDraft, FLOW, type MarkupDraft } from "../src/paint/markup-draft";
import {
  createReattachFlow,
  REATTACH_TEXT,
  type MarkupConflictRequest,
  type ReattachFlow,
} from "../src/reattach";
import { createReviewModeController, type ReviewModeController } from "../src/review-mode";
import { DONE_MESSAGES } from "../src/tools/area-done";
import { createToolController, type ToolController } from "../src/tools/tool-controller";
import { createUiRoot, isInsideUiRoot, type UiRoot } from "../src/ui-root";

const PAGE_URL = "https://example.test/";
const settle = () => new Promise((r) => setTimeout(r, 0));

const AREA: AreaV1 = {
  version: 1,
  box: [0.1, 0.2, 0.5, 0.3],
  shape: [[0.1, 0.2, 0.6, 0.2, 0.6, 0.5, 0.1, 0.5]],
  arrows: [],
};

function anchorFor(id: string): Anchor {
  return {
    version: 1,
    tagName: "button",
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

function dto(id: string, extra: Partial<FeedbackDTO>): FeedbackDTO {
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
    anchor: anchorFor("gone"),
    createdAt: "2026-01-01T00:00:00.000Z",
    resolvedAt: null,
    priority: "None",
    environment: null,
    pinNumber: 1,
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

/** Unlocated Area_Feedback. */
const unlocatedArea = (extra: Partial<FeedbackDTO> = {}) =>
  dto("u", { anchor: anchorFor("gone"), area: AREA, markupVersion: 4, ...extra });

/** Group_Feedback: items 0 (#a) and 1 (#b) resolve, item 2 (#gone2) does not. */
const groupFeedback = (extra: Partial<FeedbackDTO> = {}) =>
  dto("g", {
    createdAt: "2026-01-02T00:00:00.000Z",
    anchor: anchorFor("a"),
    area: AREA,
    group: {
      version: 1,
      items: [
        { anchor: anchorFor("b"), area: null },
        { anchor: anchorFor("gone2"), area: AREA },
      ],
    },
    markupVersion: 7,
    ...extra,
  });

type Box = { left: number; top: number; width: number; height: number };

/** Gives `node` a fixed viewport box, read by `getBoundingClientRect`. */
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
let flow: ReattachFlow;
let tools: ToolController | null;
let reattachCalls: [string, Anchor][];
let patchCalls: [string, MarkupPatch][];
let conflicts: MarkupConflictRequest[];
let respond: (id: string, patch: MarkupPatch) => Promise<ApiResult<FeedbackDTO>>;
const $ = (id: string) => document.getElementById(id)!;

/** The DTO the API returns after applying `patch` to `base`. */
function applied(base: FeedbackDTO, patch: MarkupPatch): FeedbackDTO {
  return {
    ...base,
    anchor: patch.anchor,
    area: patch.area,
    ...(patch.group === undefined ? {} : { group: patch.group }),
    markupVersion: patch.expectedMarkupVersion + 1,
  };
}

async function setup(
  list: FeedbackDTO[],
  { patchMarkup = true, withTools = false }: { patchMarkup?: boolean; withTools?: boolean } = {},
) {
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
  const api: Pick<ApiClient, "reattach" | "patchMarkup"> = {
    reattach: (id, anchor) => {
      reattachCalls.push([id, anchor]);
      return Promise.resolve({ ok: true, data: { ...list.find((f) => f.id === id)!, anchor } });
    },
  };
  if (patchMarkup) {
    api.patchMarkup = (id, patch) => {
      patchCalls.push([id, patch]);
      return respond(id, patch);
    };
  }
  tools = null;
  reviewMode = createReviewModeController({
    ui,
    onChange: (state) => {
      flow.sync();
      tools?.setMode(state);
    },
  });
  flow = createReattachFlow({
    ui,
    api,
    panel: { notifyFeedbackChanged: () => {} },
    store,
    reviewMode,
    notice,
    isExcluded,
    conflict: { show: (request) => void conflicts.push(request) },
    repaint: { draft },
  });
  if (withTools) {
    tools = createToolController({ ui, draft, canRepaint: flow.canRepaint, onDone: flow.onDone });
  }
  store.setPageUrl(PAGE_URL);
  await settle();
}

const feedbackOf = (id: string) => store.items().find((i) => i.feedback.id === id)!.feedback;

beforeEach(() => {
  document.body.innerHTML = `
    <button id="a">A</button><button id="b">B</button><button id="c">C</button>
    <section id="features"><div id="card">Card</div></section>`;
  place(document.documentElement, { left: 0, top: 0, width: 1000, height: 3000 });
  place(document.body, { left: 0, top: 0, width: 1000, height: 3000 });
  place($("c"), { left: 400, top: 20, width: 100, height: 40 });
  place($("features"), { left: 0, top: 100, width: 1000, height: 600 });
  place($("card"), { left: 50, top: 150, width: 300, height: 200 });
  reattachCalls = [];
  patchCalls = [];
  conflicts = [];
  respond = (id, patch) => {
    const base = id === "g" ? groupFeedback() : unlocatedArea();
    return Promise.resolve({ ok: true, data: applied(base, patch) });
  };
});

afterEach(() => {
  tools?.destroy();
  flow.destroy();
  reviewMode.destroy();
  store.destroy();
  notice.destroy();
  ui.remove();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("Select element (Req 10.3)", () => {
  it("sends patchMarkup with the new Anchor, area: null, the version and no group", async () => {
    await setup([unlocatedArea()]);
    expect(store.markupFor("u")!.area).toEqual(AREA);
    flow.start("u");
    expect(reviewMode.state).toEqual({ kind: "reattach", feedbackId: "u" });
    flow.select($("c"), 450, 40);

    expect(reattachCalls).toEqual([]);
    expect(patchCalls).toHaveLength(1);
    const [id, patch] = patchCalls[0]!;
    expect(id).toBe("u");
    expect(patch.anchor.selector).toBe("button#c");
    expect(patch.area).toBeNull();
    expect(patch.expectedMarkupVersion).toBe(4);
    expect("group" in patch).toBe(false);

    await settle();
    // The Feedback becomes element Feedback at the new element.
    expect(store.located.get("u")).toBe($("c"));
    expect(store.markupFor("u")!.area).toBeNull();
    expect(feedbackOf("u").markupVersion).toBe(5);
    expect(reviewMode.state.kind).toBe("off");
    expect(notice.element.textContent).toBe(REATTACH_TEXT.success);
  });

  it("uses the mvp reattach without patchMarkup or without a Markup_Version", async () => {
    await setup([unlocatedArea()], { patchMarkup: false });
    flow.start("u");
    flow.select($("c"), 450, 40);
    expect(reattachCalls.map(([id, a]) => [id, a.selector])).toEqual([["u", "button#c"]]);
    flow.destroy();
    reviewMode.destroy();
    store.destroy();
    notice.destroy();
    ui.remove();

    reattachCalls = [];
    await setup([unlocatedArea({ markupVersion: undefined })]);
    flow.start("u");
    flow.select($("c"), 450, 40);
    expect(patchCalls).toEqual([]);
    expect(reattachCalls.map(([id, a]) => [id, a.selector])).toEqual([["u", "button#c"]]);
  });
});

describe("Repaint (Req 10.1, 10.2)", () => {
  it("is offered only with patchMarkup, canEditMarkup and an Area", async () => {
    await setup(
      [unlocatedArea(), dto("n", { canEditMarkup: false, area: AREA }), dto("e", { area: null })],
      { withTools: true },
    );
    expect(flow.canRepaint("u")).toBe(true);
    expect(flow.canRepaint("n")).toBe(false);
    expect(flow.canRepaint("e")).toBe(false);

    flow.start("u");
    expect(tools!.offeredTools).toEqual(["element", "area", "arrow"]);
    reviewMode.disable();
    flow.start("n");
    expect(tools!.offeredTools).toEqual(["element"]);
    reviewMode.disable();
    flow.start("e");
    expect(tools!.offeredTools).toEqual(["element"]);
  });

  it("is not offered without patchMarkup", async () => {
    await setup([unlocatedArea()], { patchMarkup: false, withTools: true });
    expect(flow.canRepaint("u")).toBe(false);
    flow.start("u");
    expect(tools!.offeredTools).toEqual(["element"]);
  });

  it("sends the new Anchor, the new Area and the version in one PATCH", async () => {
    await setup([unlocatedArea()], { withTools: true });
    flow.start("u");
    expect(tools!.setTool("area")).toBe(true);
    expect(
      draft.addStroke({ host: $("card"), points: [20, 20, 120, 20], brush: 24, layers: [FLOW] }),
    ).toBe("added");
    tools!.markupChanged();
    const result = await flow.repaint();
    if (result === null || !result.ok) throw new Error("build failed");

    expect(reattachCalls).toEqual([]);
    expect(patchCalls).toEqual([
      ["u", { anchor: result.anchor, area: result.area, expectedMarkupVersion: 4 }],
    ]);
    expect(result.anchor.selector).toBe("div#card");
    await settle();
    expect(store.located.get("u")).toBe($("card"));
    expect(store.markupFor("u")!.area).toEqual(result.area);
    expect(draft.isEmpty()).toBe(true);
    expect(reviewMode.state.kind).toBe("off");
  });

  it("runs through the ToolController Done and keeps the draft on a refusal", async () => {
    await setup([unlocatedArea()], { withTools: true });
    flow.start("u");
    expect(tools!.setTool("area")).toBe(true);
    expect(tools!.done()).toBe(true);
    await settle();
    expect(notice.element.textContent).toBe(DONE_MESSAGES.empty);
    expect(patchCalls).toEqual([]);
    expect(reviewMode.state.kind).toBe("reattach");

    expect(
      draft.addStroke({ host: $("card"), points: [20, 20, 120, 20], brush: 24, layers: [FLOW] }),
    ).toBe("added");
    expect(tools!.done()).toBe(true);
    await settle();
    expect(patchCalls).toHaveLength(1);
    expect(patchCalls[0]![1].area).not.toBeNull();
  });
});

describe("One Group_Item (Req 16.12)", () => {
  it("replaces only that item and sends the full anchor, area and group with the version", async () => {
    await setup([groupFeedback()]);
    flow.startItem("g", 2);
    expect(reviewMode.state).toEqual({ kind: "reattach", feedbackId: "g" });
    expect(flow.itemIndex).toBe(2);
    expect(flow.indicator.textContent).toBe(REATTACH_TEXT.itemIndicator("Title g", 3));

    flow.select($("c"), 450, 40);
    expect(reattachCalls).toEqual([]);
    expect(patchCalls).toHaveLength(1);
    const [id, patch] = patchCalls[0]!;
    expect(id).toBe("g");
    expect(patch.anchor).toEqual(anchorFor("a"));
    expect(patch.area).toEqual(AREA);
    expect(patch.expectedMarkupVersion).toBe(7);
    expect(patch.group!.version).toBe(1);
    expect(patch.group!.items).toHaveLength(2);
    expect(patch.group!.items[0]).toEqual({ anchor: anchorFor("b"), area: null });
    expect(patch.group!.items[1]!.anchor.selector).toBe("button#c");
    expect(patch.group!.items[1]!.area).toBeNull();

    await settle();
    expect(store.itemsFor("g")!.map((i) => i.target)).toEqual([$("a"), $("b"), $("c")]);
    expect(reviewMode.state.kind).toBe("off");
  });

  it("is refused for a resolved item, without canEditMarkup and without patchMarkup", async () => {
    await setup([groupFeedback(), groupFeedback({ id: "r", canEditMarkup: false })]);
    flow.startItem("g", 1);
    flow.startItem("r", 2);
    flow.startItem("g", 9);
    expect(reviewMode.state.kind).toBe("off");
    flow.destroy();
    reviewMode.destroy();
    store.destroy();
    notice.destroy();
    ui.remove();

    await setup([groupFeedback()], { patchMarkup: false });
    flow.startItem("g", 2);
    expect(reviewMode.state.kind).toBe("off");
  });
});

describe("Failures (Req 10.4, 20.9 to 20.11)", () => {
  it("opens the ConflictDialog on a 409 with current; Keep mine resends with its version", async () => {
    await setup([unlocatedArea()]);
    const theirs = (version: number) =>
      unlocatedArea({ anchor: anchorFor("b"), area: null, markupVersion: version });
    let version = 8;
    respond = () =>
      Promise.resolve({
        ok: false,
        kind: "conflict",
        message: "Someone else changed this markup.",
        current: theirs(++version),
      });
    flow.start("u");
    flow.select($("c"), 450, 40);
    await settle();

    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]!.feedbackId).toBe("u");
    expect(conflicts[0]!.current.markupVersion).toBe(9);
    expect(conflicts[0]!.patch).toEqual(patchCalls[0]![1]);
    expect(reviewMode.state.kind).toBe("reattach");
    expect(notice.element.getAttribute("data-tone")).not.toBe("error");
    // Never retried without the reviewer.
    expect(patchCalls).toHaveLength(1);

    conflicts[0]!.keepMine();
    conflicts[0]!.keepMine();
    expect(patchCalls).toHaveLength(2);
    expect(patchCalls[1]![1]).toEqual({ ...patchCalls[0]![1], expectedMarkupVersion: 9 });
    await settle();
    // A second conflict shows the dialog again with the newer stored Markup.
    expect(conflicts).toHaveLength(2);
    expect(conflicts[1]!.current.markupVersion).toBe(10);
    expect(patchCalls).toHaveLength(2);

    conflicts[1]!.useTheirs();
    expect(feedbackOf("u").markupVersion).toBe(10);
    expect(store.located.get("u")).toBe($("b"));
    expect(reviewMode.state.kind).toBe("off");
    expect(patchCalls).toHaveLength(2);
  });

  it("keeps the mvp behavior for other failures and for a 409 without current", async () => {
    await setup([unlocatedArea()]);
    respond = () => Promise.resolve({ ok: false, kind: "server", message: "Server error." });
    flow.start("u");
    flow.select($("c"), 450, 40);
    await settle();
    expect(conflicts).toEqual([]);
    expect(reviewMode.state.kind).toBe("reattach");
    expect(notice.element.getAttribute("data-tone")).toBe("error");
    expect(notice.element.textContent).toBe(REATTACH_TEXT.failed("Server error."));

    respond = () => Promise.resolve({ ok: false, kind: "conflict", message: "Conflict." });
    flow.select($("c"), 450, 40);
    await settle();
    expect(conflicts).toEqual([]);
    expect(notice.element.textContent).toBe(REATTACH_TEXT.failed("Conflict."));
    expect(reviewMode.state.kind).toBe("reattach");
    expect(store.located.has("u")).toBe(false);
  });
});
