// annotation-tools task 9.1: the GroupDraft and GroupList (Req 16.2 to 16.7, 18.8).
//
// jsdom has no layout and no canvas, so element boxes are supplied by the test and the PaintLayer
// gets no 2D context. The ToolController, MarkupDraft, PaintLayer, AreaBuilder, Composer, Notice
// and GroupDraft are the real code; the ApiClient is the Host_Interface, recorded here.
import type { CreateFeedbackInput, FeedbackDTO } from "@pinpoint/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createComposer, type Composer } from "../src/composer";
import {
  createGroupDraft,
  GROUP_PAGE_MESSAGE,
  GROUP_TOO_LARGE_MESSAGE,
  groupSubmission,
  isPayloadTooLarge,
  type GroupDraft,
} from "../src/group/group-draft";
import type { ApiResult } from "../src/hosts";
import { createNotice, type Notice } from "../src/notice";
import { createMarkupDraft, FLOW, type MarkupDraft } from "../src/paint/markup-draft";
import { createPaintLayer, type PaintLayer } from "../src/paint/paint-layer";
import { GROUP_OUTLINE_BADGE_CLASS } from "../src/styles";
import { createAreaDoneFlow, DONE_MESSAGES } from "../src/tools/area-done";
import { createToolController, type ToolController } from "../src/tools/tool-controller";
import { createUiRoot, type UiRoot } from "../src/ui-root";

type Box = { left: number; top: number; width: number; height: number };

function place(node: Element, left: number, top: number, width: number, height: number): void {
  const b: Box = { left, top, width, height };
  node.getBoundingClientRect = () =>
    ({
      ...b,
      x: left,
      y: top,
      right: left + width,
      bottom: top + height,
      toJSON: () => b,
    }) as DOMRect;
}

const rectOf = (node: Element) => node.getBoundingClientRect();
const $ = (id: string) => document.getElementById(id)!;
const settle = () => new Promise((r) => setTimeout(r, 0));

const created = (input: CreateFeedbackInput): FeedbackDTO => ({
  id: "f1",
  projectId: "p",
  pageId: "page",
  canonicalUrl: "http://localhost/",
  authorId: "u",
  authorName: "U",
  title: input.title,
  body: input.body,
  category: input.category,
  status: "Open",
  anchor: input.anchor,
  createdAt: "2026-01-01T00:00:00.000Z",
  resolvedAt: null,
  priority: "None",
  environment: null,
  pinNumber: 1,
  contentVersion: 1,
  editedAt: null,
});

let ui: UiRoot;
let draft: MarkupDraft;
let notice: Notice;
let composer: Composer;
let layer: PaintLayer;
let group: GroupDraft;
let tools: ToolController;
let calls: CreateFeedbackInput[];
let respond: (input: CreateFeedbackInput) => Promise<ApiResult<FeedbackDTO>>;

/**
 * body (0, 0, 1000, 3000)
 *   header#top, fixed (0, 0, 1000, 60) > span#logo
 *   section#features (0, 100, 1000, 600) > div#card-a, div#card-b
 */
function page(): void {
  document.body.innerHTML = `
    <header id="top" style="position: fixed"><span id="logo">Logo</span></header>
    <section id="features"><div id="card-a">Fast</div><div id="card-b">Safe</div></section>`;
  place(document.documentElement, 0, 0, 1000, 3000);
  place(document.body, 0, 0, 1000, 3000);
  place($("top"), 0, 0, 1000, 60);
  place($("logo"), 10, 10, 100, 40);
  place($("features"), 0, 100, 1000, 600);
  place($("card-a"), 50, 150, 300, 200);
  place($("card-b"), 400, 150, 300, 200);
}

function setup(): void {
  ui = createUiRoot(document);
  draft = createMarkupDraft(rectOf);
  notice = createNotice(ui);
  composer = createComposer({
    ui,
    api: {
      createFeedback: (input) => {
        calls.push(input);
        return respond(input);
      },
    },
    onCreated: () => undefined,
  });
  layer = createPaintLayer({
    ui,
    draft,
    rectOf,
    viewport: () => ({ width: 1024, height: 768 }),
    pixelRatio: () => 1,
    getContext: () => null,
  });
  const notify = (text: string, tone: "info" | "error") => notice.show(text, tone);
  const flow = createAreaDoneFlow({ draft, composer, notify, layer, isActive: () => tools.active });
  // The ToolController reads the GroupDraft through its port, created after the switcher exists.
  tools = createToolController({
    ui,
    draft,
    layer,
    group: {
      get size() {
        return (group as GroupDraft | undefined)?.size ?? 0;
      },
      clear: () => group.clear(),
    },
    isComposerOpen: () => composer.isOpen,
    onDone: (ctx) => {
      group.onDone(ctx);
      flow.onDone(ctx);
    },
  });
  // The GroupList lives in the MarkupPanel slot, as the integration mounts it.
  group = createGroupDraft({
    slot: tools.switcher.groupSlot,
    draft,
    composer,
    notify,
    layer,
    announce: (text) => tools.announce(text),
    onChange: () => tools.refresh(),
    onDraftChanged: () => tools.markupChanged(),
    collecting: () => tools.state.group && tools.mode.kind === "select",
    isActive: () => tools.active,
    page: "http://localhost/",
  });
  tools.setMode({ kind: "select" });
  expect(tools.setGroup(true)).toBe(true);
}

/** Clicks an element at its top-left corner plus (5, 5), as the ClickInterceptor reports it. */
function click(id: string): boolean {
  const r = $(id).getBoundingClientRect();
  return group.onSelect($(id), r.left + 5, r.top + 5);
}

function paintCard(id = "card-a"): void {
  expect(
    draft.addStroke({ host: $(id), points: [20, 20, 120, 20], brush: 24, layers: [FLOW] }),
  ).toBe("added");
  tools.markupChanged();
}

/** Draws and releases an Arrow on `host`, as the PaintSurface reports it. */
function releaseArrow(host: Element, layers: Iterable<Element | typeof FLOW>): void {
  const result = draft.addArrow({ host, sx: 10, sy: 10, ex: 200, ey: 30, layers });
  expect(result.kind).toBe("added");
  group.onArrowEnd(result);
}

const listItems = () =>
  [...tools.switcher.groupSlot.querySelectorAll("li > span")].map((n) => n.textContent);
const badges = () =>
  [...layer.element.querySelectorAll(`.${GROUP_OUTLINE_BADGE_CLASS}`)].map((n) => n.textContent);
const q = <E extends Element>(selector: string) => ui.shadow.querySelector<E>(selector)!;
const text = () => q<HTMLTextAreaElement>('[name="text"]');
const submit = () => q<HTMLButtonElement>('button[type="submit"]');
const status = () => q<HTMLElement>('[role="dialog"] [role="status"]');

async function send(value = "Same spacing issue"): Promise<void> {
  text().value = value;
  // Priority is required and never None (feedback-improvements Req 5.6).
  q<HTMLSelectElement>('[name="priority"]').value = "Medium";
  submit().click();
  await settle();
}

beforeEach(() => {
  calls = [];
  respond = (input) => Promise.resolve({ ok: true, data: created(input) });
  page();
  setup();
});

afterEach(() => {
  group.destroy();
  tools.destroy();
  composer.destroy();
  notice.destroy();
  layer.destroy();
  ui.remove();
  document.body.replaceChildren();
});

describe("groupSubmission", () => {
  const anchor = (selector: string) =>
    ({ version: 1, selector, relativeX: 0.5, relativeY: 0.5 }) as never;

  it("sends one item without `group` (Req 16.4)", () => {
    expect(groupSubmission([])).toBeNull();
    expect(groupSubmission([{ anchor: anchor("#a"), area: null }])).toEqual({
      anchor: anchor("#a"),
    });
  });

  it("puts items 2 to n in `group`, in order (Req 16.5)", () => {
    const sub = groupSubmission([
      { anchor: anchor("#a"), area: null },
      { anchor: anchor("#b"), area: null },
      { anchor: anchor("#c"), area: null },
    ]);
    expect(sub?.anchor).toEqual(anchor("#a"));
    expect(sub?.group).toEqual({
      version: 1,
      items: [
        { anchor: anchor("#b"), area: null },
        { anchor: anchor("#c"), area: null },
      ],
    });
  });
});

describe("isPayloadTooLarge", () => {
  it("accepts the API code and the 413 shape of ApiClients without codes", () => {
    expect(
      isPayloadTooLarge({ ok: false, kind: "validation", message: "x", code: "payload_too_large" }),
    ).toBe(true);
    expect(
      isPayloadTooLarge({ ok: false, kind: "validation", message: "Request body is too large." }),
    ).toBe(true);
    expect(
      isPayloadTooLarge({ ok: false, kind: "validation", message: "Invalid", fields: ["group"] }),
    ).toBe(false);
    expect(isPayloadTooLarge({ ok: false, kind: "server", message: "too large" })).toBe(false);
  });
});

describe("collecting Group_Items", () => {
  it("adds element clicks as numbered items and opens no Composer (Req 16.2, 16.3)", () => {
    expect(click("card-a")).toBe(true);
    expect(click("card-b")).toBe(true);
    expect(composer.isOpen).toBe(false);
    expect(tools.state.group).toBe(true);
    expect(group.size).toBe(2);
    expect(group.items.map((i) => i.anchor.selector)).toEqual(["div#card-a", "div#card-b"]);
    expect(listItems()).toEqual(["Item 1: Element", "Item 2: Element"]);
    expect(badges()).toEqual(["1", "2"]);
    expect(ui.shadow.contains(group.element)).toBe(true);
    // Done is offered with the Element_Tool once the Group has items.
    const done = [...tools.switcher.element.querySelectorAll("button")].find(
      (b) => b.textContent === "Done",
    );
    expect(done?.hidden).toBe(false);
  });

  it("does not collect while the Group toggle is off", () => {
    tools.setGroup(false);
    expect(click("card-a")).toBe(false);
    expect(group.size).toBe(0);
    expect(group.element.isConnected).toBe(false);
  });

  it("removes one item and renumbers, and Clear empties the list (Req 16.3)", () => {
    click("card-a");
    click("card-b");
    click("logo");
    const remove = group.element.querySelector<HTMLButtonElement>('[aria-label="Remove item 2"]');
    remove!.click();
    expect(group.items.map((i) => i.anchor.selector)).toEqual(["div#card-a", "span#logo"]);
    expect(listItems()).toEqual(["Item 1: Element", "Item 2: Element"]);
    expect(badges()).toEqual(["1", "2"]);

    [...group.element.querySelectorAll("button")]
      .find((b) => b.textContent === "Clear group")!
      .click();
    expect(group.size).toBe(0);
    expect(badges()).toEqual([]);
    expect(group.element.isConnected).toBe(false);
    expect(tools.switcher.groupSlot.childElementCount).toBe(0);
  });

  it("adds an Area on Done and clears the draft, and each released Arrow as its own item", async () => {
    tools.setTool("area");
    paintCard();
    expect(tools.done()).toBe(true);
    await settle();
    expect(composer.isOpen).toBe(false);
    expect(draft.isEmpty()).toBe(true);
    expect(group.items.map((i) => i.kind)).toEqual(["area"]);
    expect(group.items[0]!.area).not.toBeNull();

    tools.setTool("arrow");
    releaseArrow($("card-b"), [FLOW]);
    await settle();
    expect(draft.arrows()).toHaveLength(0);
    expect(draft.canUndo()).toBe(false);
    expect(group.items.map((i) => i.kind)).toEqual(["area", "arrow"]);
    expect(group.items[1]!.area?.arrows).toHaveLength(1);
    expect(listItems()).toEqual(["Item 1: Area", "Item 2: Arrow"]);
  });

  it("runs the layer check per item, so one Group mixes fixed and scrolling items (Req 18.8)", async () => {
    tools.setTool("arrow");
    releaseArrow($("card-a"), [FLOW]);
    releaseArrow($("logo"), [$("top")]);
    await settle();
    expect(group.size).toBe(2);
    expect(group.items[1]!.element.closest("#top")).not.toBeNull();

    // One Arrow that itself crosses fixed and scrolling content is refused and kept.
    releaseArrow($("card-a"), [FLOW, $("top")]);
    await settle();
    expect(group.size).toBe(2);
    expect(notice.element.textContent).toBe(DONE_MESSAGES.mixed_layers);
    expect(draft.arrows()).toHaveLength(1);
  });
});

describe("submitting the Group", () => {
  it("sends a single item as ordinary Feedback without `group` (Req 16.4)", async () => {
    click("card-a");
    expect(tools.done()).toBe(true);
    expect(composer.isOpen).toBe(true);
    await send();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.anchor.selector).toBe("div#card-a");
    expect("group" in calls[0]!).toBe(false);
    expect("area" in calls[0]!).toBe(false);
    expect(group.size).toBe(0);
  });

  it("opens one Composer and creates one Feedback with every item (Req 16.4, 16.5)", async () => {
    tools.setTool("area");
    paintCard();
    tools.done();
    await settle();
    click("card-b");
    click("logo");
    expect(tools.done()).toBe(true);
    expect(composer.isOpen).toBe(true);
    await send();
    expect(calls).toHaveLength(1);
    const sent = calls[0]!;
    expect(sent.anchor.selector).toBe("div#card-a");
    expect(sent.area).toEqual(expect.objectContaining({ version: 1 }));
    expect(sent.group?.items.map((i) => [i.anchor.selector, i.area])).toEqual([
      ["div#card-b", null],
      ["span#logo", null],
    ]);
    expect(composer.isOpen).toBe(false);
    expect(group.size).toBe(0);
    expect(badges()).toEqual([]);
  });

  it("keeps the draft and shows the size message on a 413 (Req 16.7)", async () => {
    respond = () =>
      Promise.resolve({ ok: false, kind: "validation", message: "Request body is too large." });
    click("card-a");
    click("card-b");
    click("logo");
    tools.done();
    await send();
    expect(composer.isOpen).toBe(true);
    expect(text().value).toBe("Same spacing issue");
    expect(status().textContent).toBe(GROUP_TOO_LARGE_MESSAGE);
    expect(notice.element.textContent).toBe(GROUP_TOO_LARGE_MESSAGE);
    expect(group.size).toBe(3);

    // Removing an item updates the payload of the open Composer.
    respond = (input) => Promise.resolve({ ok: true, data: created(input) });
    group.element.querySelector<HTMLButtonElement>('[aria-label="Remove item 3"]')!.click();
    expect(composer.isOpen).toBe(true);
    q<HTMLSelectElement>('[name="priority"]').value = "Medium";
    submit().click();
    await settle();
    expect(calls).toHaveLength(2);
    expect(calls[1]!.group?.items).toHaveLength(1);
    expect(group.size).toBe(0);
  });
});

describe("Page changes", () => {
  it("blocks new items and discards the Group only after confirmation (Req 16.6)", () => {
    click("card-a");
    group.setPage("http://localhost/pricing");
    expect(group.stale).toBe(true);
    expect(group.element.textContent).toContain(GROUP_PAGE_MESSAGE);
    expect(notice.element.textContent).toBe(GROUP_PAGE_MESSAGE);
    expect(group.size).toBe(1);

    expect(click("card-b")).toBe(true);
    expect(group.size).toBe(1);
    expect(tools.done()).toBe(true);
    expect(composer.isOpen).toBe(false);

    [...group.element.querySelectorAll("button")].find((b) => b.textContent === "Discard")!.click();
    expect(group.size).toBe(0);
    expect(group.stale).toBe(false);
    expect(click("card-b")).toBe(true);
    expect(group.size).toBe(1);
  });

  it("allows the Group again when the reviewer returns to its Page", () => {
    click("card-a");
    group.setPage("http://localhost/pricing");
    group.setPage("http://localhost/");
    expect(group.stale).toBe(false);
    tools.done();
    expect(composer.isOpen).toBe(true);
  });
});

describe("ToolController port", () => {
  it("uses the Group size in the Escape question and discards on a second Escape (gap 9)", () => {
    click("card-a");
    click("card-b");
    expect(tools.onEscape()).toBe(true);
    expect(tools.switcher.element.textContent).toContain("Discard 2 grouped items?");
    expect(tools.onEscape()).toBe(true);
    expect(group.size).toBe(0);
  });

  it("clears the Group when Review_Mode turns off", () => {
    click("card-a");
    tools.setMode({ kind: "off" });
    expect(group.size).toBe(0);
    expect(group.element.isConnected).toBe(false);
  });
});
