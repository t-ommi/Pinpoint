// annotation-tools task 9.6: grouping, reattach, Markup editing and conflicts through
// initAnnotation, so the wiring of task 9.5 is covered with the real ConflictDialog, Composer,
// toolbar and Review_Mode listeners (Req 10.1, 10.3, 12.2, 14.2, 16.4, 16.6, 16.12, 17.1, 17.2,
// 17.5, 17.7, 20.10, 20.11). The component tests (group-draft, reattach-markup, markup-edit,
// conflict) cover the single flows in more detail. The UiRoot's shadow root is closed, so the test
// captures it when initAnnotation attaches it. jsdom has no layout, so element boxes are supplied.
import type { Anchor, AreaV1, CreateFeedbackInput, FeedbackDTO } from "@pinpoint/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initAnnotation, type AnnotationHandle } from "../src";
import { CONFLICT_TEXT } from "../src/conflict";
import { GROUP_PAGE_MESSAGE } from "../src/group/group-draft";
import type { ApiClient, ApiResult, MarkupPatch, PanelHost } from "../src/hosts";
import {
  AREA_HIGHLIGHT_CLASS,
  COMPOSER_CLASS,
  CONFLICT_CLASS,
  PAINT_SURFACE_CLASS,
  TOOLBAR_CLASS,
} from "../src/styles";
import { UI_ROOT_TAG } from "../src/ui-root";
import { testHosts } from "./helpers/hosts";

const PROJECT_ID = "6f1c1d3e-2a4b-4c5d-8e9f-0a1b2c3d4e5f";
const PAGE = "https://example.test/page";
const OTHER_PAGE = "https://example.test/other";
const originalAttachShadow = Element.prototype.attachShadow;

let shadow: ShadowRoot;
let handle: AnnotationHandle | null = null;

const flush = () => new Promise((r) => setTimeout(r, 0));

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

const AREA: AreaV1 = {
  version: 1,
  box: [0.1, 0.1, 0.5, 0.5],
  shape: [[0.1, 0.1, 0.6, 0.1, 0.6, 0.6, 0.1, 0.6]],
  arrows: [],
};

function dto(id: string, extra: Partial<FeedbackDTO> = {}): FeedbackDTO {
  return {
    id,
    projectId: PROJECT_ID,
    pageId: "page",
    canonicalUrl: PAGE,
    authorId: "u",
    authorName: "U",
    title: `Title ${id}`,
    body: "Body",
    category: "Bug",
    status: "Open",
    anchor: anchor("card"),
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

function place(node: Element, left: number, top: number, width: number, height: number): void {
  node.getBoundingClientRect = () =>
    ({
      left,
      top,
      width,
      height,
      x: left,
      y: top,
      right: left + width,
      bottom: top + height,
      toJSON: () => ({}),
    }) as DOMRect;
}

function hostDiv(id: string, left = 10, top = 20): HTMLDivElement {
  const node = document.body.appendChild(document.createElement("div"));
  node.id = id;
  node.textContent = id;
  place(node, left, top, 200, 100);
  return node;
}

function key(target: EventTarget, k: string): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key: k,
    bubbles: true,
    composed: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event;
}

function click(target: Element): MouseEvent {
  const event = new MouseEvent("click", {
    bubbles: true,
    composed: true,
    cancelable: true,
    button: 0,
    clientX: 50,
    clientY: 50,
  });
  target.dispatchEvent(event);
  return event;
}

/** Records the panel subscriptions, so the test can send edit and reattach requests. */
interface PanelRequests {
  edit: (id: string) => void;
  reattach: (id: string) => void;
  item: (id: string, index: number) => void;
}

interface Started {
  h: AnnotationHandle;
  requests: PanelRequests;
  patches: [string, MarkupPatch][];
  created: CreateFeedbackInput[];
}

let respond: (id: string, patch: MarkupPatch) => Promise<ApiResult<FeedbackDTO>>;

function applied(base: FeedbackDTO, patch: MarkupPatch): FeedbackDTO {
  return {
    ...base,
    anchor: patch.anchor,
    area: patch.area,
    ...(patch.group === undefined ? {} : { group: patch.group }),
    markupVersion: patch.expectedMarkupVersion + 1,
    markupEditedAt: "2026-02-01T00:00:00.000Z",
  };
}

async function start(
  list: FeedbackDTO[],
  { patchMarkup = true }: { patchMarkup?: boolean } = {},
): Promise<Started> {
  const hosts = testHosts();
  const requests: PanelRequests = { edit: () => {}, reattach: () => {}, item: () => {} };
  const patches: [string, MarkupPatch][] = [];
  const created: CreateFeedbackInput[] = [];
  const panel: PanelHost = {
    ...hosts.panel,
    onReattachRequested: (cb) => {
      requests.reattach = cb;
      return () => {};
    },
    onMarkupEditRequested: (cb) => {
      requests.edit = cb;
      return () => {};
    },
    onItemReattachRequested: (cb) => {
      requests.item = cb;
      return () => {};
    },
  };
  const api: ApiClient = {
    ...hosts.api,
    listPageFeedback: () => Promise.resolve({ ok: true, data: list }),
    createFeedback: (input) => {
      created.push(input);
      return Promise.resolve({
        ok: true,
        data: dto("new", { anchor: input.anchor, area: input.area ?? null }),
      });
    },
    ...(patchMarkup
      ? {
          patchMarkup: (id: string, patch: MarkupPatch) => {
            patches.push([id, patch]);
            return respond(id, patch);
          },
        }
      : {}),
  };
  const h = initAnnotation({ projectId: PROJECT_ID, ...hosts, api, panel, document });
  handle = h;
  h.setPageUrl(PAGE);
  await flush();
  return { h, requests, patches, created };
}

const $ = (id: string) => document.getElementById(id)!;
const inShadow = <T extends Element = HTMLElement>(selector: string) =>
  shadow.querySelector<T>(selector);
const toolButton = (tool: string) =>
  inShadow<HTMLButtonElement>(`.${TOOLBAR_CLASS} button[data-tool="${tool}"]`)!;
const actionButton = (action: string, index?: number) =>
  inShadow<HTMLButtonElement>(
    `button[data-action="${action}"]${index === undefined ? "" : `[data-index="${index}"]`}`,
  )!;
const groupItems = () =>
  [...shadow.querySelectorAll('[aria-label="Grouped items"] li span')].map((n) => n.textContent);
const storedArea = (id: string) => inShadow(`g.${AREA_HIGHLIGHT_CLASS}[data-feedback-id="${id}"]`);
const storedPin = (id: string) => inShadow(`button[data-feedback-id="${id}"]`);
const conflictDialog = () => inShadow(`.${CONFLICT_CLASS}`)!;
const conflictButton = (text: string) =>
  [...conflictDialog().querySelectorAll("button")].find((b) => b.textContent === text)!;

/** Records listeners added to the document, its root element and the window. */
function trackPageListeners() {
  const watched: EventTarget[] = [document, document.documentElement, window];
  const added: {
    target: EventTarget;
    type: string;
    listener: EventListenerOrEventListenerObject | null;
    capture: boolean;
    signal: AbortSignal | undefined;
    removed: boolean;
  }[] = [];
  const proto = EventTarget.prototype;
  const realAdd = proto.addEventListener;
  const realRemove = proto.removeEventListener;
  const captureOf = (o: boolean | EventListenerOptions | undefined) =>
    typeof o === "boolean" ? o : o?.capture === true;
  vi.spyOn(proto, "addEventListener").mockImplementation(function (
    this: EventTarget,
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ) {
    if (watched.includes(this)) {
      const signal = typeof options === "object" ? options.signal : undefined;
      added.push({
        target: this,
        type,
        listener,
        capture: captureOf(options),
        signal,
        removed: false,
      });
    }
    realAdd.call(this, type, listener, options);
  });
  vi.spyOn(proto, "removeEventListener").mockImplementation(function (
    this: EventTarget,
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | EventListenerOptions,
  ) {
    for (const l of added) {
      if (l.target === this && l.type === type && l.listener === listener) {
        if (l.capture === captureOf(options)) l.removed = true;
      }
    }
    realRemove.call(this, type, listener, options);
  });
  return {
    /** Live listener signatures, sorted, so two states can be compared. */
    live: () =>
      added
        .filter((l) => !l.removed && l.signal?.aborted !== true)
        .map((l) => `${l.target === window ? "window" : "doc"}:${l.type}:${l.capture}`)
        .sort(),
  };
}

beforeEach(() => {
  // jsdom's selector engine (nwsapi) adds its own document listeners on first use.
  document.querySelectorAll("*");
  vi.spyOn(Element.prototype, "attachShadow").mockImplementation(function (
    this: Element,
    init: ShadowRootInit,
  ) {
    shadow = originalAttachShadow.call(this, init);
    return shadow;
  });
  // jsdom has no canvas; the PaintLayer then positions its canvases and draws nothing.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  place(document.documentElement, 0, 0, 1000, 3000);
  place(document.body, 0, 0, 1000, 3000);
  respond = (id, patch) => Promise.resolve({ ok: true, data: applied(dto(id), patch) });
});

afterEach(() => {
  handle?.destroy();
  handle = null;
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("grouping (Req 16.4, 16.6)", () => {
  it("submits a single-item Group as ordinary Feedback with no `group`", async () => {
    const { h, created } = await start([]);
    hostDiv("a");
    h.enable();
    key(document.body, "g");
    click($("a"));
    expect(groupItems()).toEqual(["Item 1: Element"]);
    const composer = () => inShadow(`.${COMPOSER_CLASS}`);
    expect(composer() === null || composer()!.hidden).toBe(true);

    actionButton("done").click();
    expect(composer()!.hidden).toBe(false);
    composer()!.querySelector("textarea")!.value = "Spacing is off";
    composer()!.querySelector<HTMLSelectElement>('[name="priority"]')!.value = "Medium";
    const form = composer()!.matches("form") ? composer()! : composer()!.querySelector("form")!;
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await flush();

    expect(created).toHaveLength(1);
    expect(created[0]!.anchor.selector).toBe("div#a");
    expect("group" in created[0]!).toBe(false);
    expect("area" in created[0]!).toBe(false);
    expect(groupItems()).toEqual([]);
  });

  it("blocks new items after a Page change and discards the Group only on confirmation", async () => {
    const { h, created } = await start([]);
    hostDiv("a");
    hostDiv("b", 300, 20);
    h.enable();
    key(document.body, "g");
    click($("a"));

    h.setPageUrl(OTHER_PAGE);
    await flush();
    const prompt = [...shadow.querySelectorAll('[role="alert"]')].find((n) =>
      n.textContent?.includes(GROUP_PAGE_MESSAGE),
    ) as HTMLElement | undefined;
    expect(prompt?.hidden).toBe(false);
    // The draft is kept until the reviewer confirms; no item is added and nothing is sent.
    click($("b"));
    actionButton("done").click();
    expect(groupItems()).toEqual(["Item 1: Element"]);
    const composer = inShadow(`.${COMPOSER_CLASS}`);
    expect(composer === null || composer.hidden).toBe(true);

    actionButton("group-discard").click();
    expect(groupItems()).toEqual([]);
    click($("b"));
    expect(groupItems()).toEqual(["Item 1: Element"]);
    expect(created).toEqual([]);
  });
});

describe("reattach (Req 10.1, 10.3, 16.12)", () => {
  const unlocated = (extra: Partial<FeedbackDTO> = {}) =>
    dto("u", { anchor: anchor("gone"), markupVersion: 4, ...extra });

  it("offers Repaint only with patchMarkup and canEditMarkup", async () => {
    const a = await start([unlocated(), unlocated({ id: "n", canEditMarkup: false })]);
    a.requests.reattach("u");
    expect(toolButton("area").hidden).toBe(false);
    expect(toolButton("arrow").hidden).toBe(false);
    a.h.disable();
    a.requests.reattach("n");
    expect(toolButton("element").hidden).toBe(false);
    expect(toolButton("area").hidden).toBe(true);
    expect(toolButton("arrow").hidden).toBe(true);
    a.h.destroy();

    const b = await start([unlocated()], { patchMarkup: false });
    b.requests.reattach("u");
    expect(toolButton("area").hidden).toBe(true);
  });

  it("sends the new Anchor, area: null and the version for a selected element", async () => {
    const { requests, patches } = await start([unlocated()]);
    hostDiv("c");
    requests.reattach("u");
    click($("c"));
    expect(patches).toHaveLength(1);
    const [id, patch] = patches[0]!;
    expect(id).toBe("u");
    expect(patch.anchor.selector).toBe("div#c");
    expect(patch.area).toBeNull();
    expect(patch.expectedMarkupVersion).toBe(4);
    expect("group" in patch).toBe(false);
  });

  it("replaces only the chosen Group_Item and sends the full anchor, area and group", async () => {
    hostDiv("card");
    const group = dto("g", {
      group: {
        version: 1,
        items: [
          { anchor: anchor("b"), area: null },
          { anchor: anchor("gone"), area: AREA },
        ],
      },
      markupVersion: 7,
    });
    hostDiv("b", 300, 20);
    const { requests, patches } = await start([group]);
    hostDiv("c", 600, 20);
    requests.item("g", 2);
    click($("c"));
    expect(patches).toHaveLength(1);
    const patch = patches[0]![1];
    expect(patch.anchor).toEqual(anchor("card"));
    expect(patch.area).toEqual(AREA);
    expect(patch.expectedMarkupVersion).toBe(7);
    expect(patch.group!.items[0]).toEqual({ anchor: anchor("b"), area: null });
    expect(patch.group!.items[1]!.anchor.selector).toBe("div#c");
    expect(patch.group!.items[1]!.area).toBeNull();
  });
});

describe("Markup edit (Req 17.1, 17.2, 17.5, 17.7)", () => {
  it("hides the stored highlight and Pin, and cancel sends nothing and shows them again", async () => {
    hostDiv("card");
    const { h, requests, patches } = await start([dto("f1")]);
    expect(storedArea("f1")).not.toBeNull();
    expect(storedPin("f1")).not.toBeNull();

    h.enable();
    requests.edit("f1");
    expect(storedArea("f1")).toBeNull();
    expect(storedPin("f1")).toBeNull();
    expect(toolButton("area").getAttribute("aria-pressed")).toBe("true");

    key(document.body, "Escape");
    await flush();
    expect(patches).toEqual([]);
    expect(storedArea("f1")).not.toBeNull();
    expect(storedPin("f1")).not.toBeNull();

    // The "Cancel edit" control does the same.
    requests.edit("f1");
    actionButton("edit-cancel").click();
    await flush();
    expect(patches).toEqual([]);
    expect(storedArea("f1")).not.toBeNull();
  });

  it("is not started for Feedback without canEditMarkup or without patchMarkup", async () => {
    hostDiv("card");
    const a = await start([dto("f1", { canEditMarkup: false })]);
    a.requests.edit("f1");
    expect(storedArea("f1")).not.toBeNull();
    expect(inShadow(`.${TOOLBAR_CLASS}`)!.hidden).toBe(true);
    a.h.destroy();

    const b = await start([dto("f1")], { patchMarkup: false });
    b.requests.edit("f1");
    expect(storedArea("f1")).not.toBeNull();
    expect(inShadow(`.${TOOLBAR_CLASS}`)!.hidden).toBe(true);
  });

  it("promotes item 2 when the Primary_Item is removed and saves one item with group: null", async () => {
    hostDiv("card");
    hostDiv("b", 300, 20);
    const group = dto("g", {
      group: { version: 1, items: [{ anchor: anchor("b"), area: null }] },
      markupVersion: 7,
    });
    const { h, requests, patches } = await start([group]);
    h.enable();
    requests.edit("g");
    actionButton("edit-remove", 0).click();
    actionButton("edit-save").click();
    await vi.waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toEqual([
      "g",
      { anchor: anchor("b"), area: null, group: null, expectedMarkupVersion: 7 },
    ]);
  });
});

/** A 409 `markup_conflict` with the current Feedback. */
const conflictWith = (current: FeedbackDTO): Promise<ApiResult<FeedbackDTO>> =>
  Promise.resolve({
    ok: false,
    kind: "conflict",
    message: "Someone else changed this markup.",
    current,
  });

describe("conflicts (Req 20.10, 20.11)", () => {
  async function editAndSave() {
    hostDiv("card");
    hostDiv("theirs", 300, 20);
    const started = await start([dto("f1")]);
    started.h.enable();
    started.requests.edit("f1");
    actionButton("edit-save").click();
    await vi.waitFor(() => expect(conflictDialog().hidden).toBe(false));
    return started;
  }

  it('"Use theirs" discards the draft and renders the current stored Markup', async () => {
    respond = () =>
      conflictWith(dto("f1", { anchor: anchor("theirs"), area: null, markupVersion: 9 }));
    const { requests, patches } = await editAndSave();
    expect(patches).toHaveLength(1);
    expect(conflictDialog().getAttribute("role")).toBe("alertdialog");

    conflictButton(CONFLICT_TEXT.useTheirs).click();
    expect(conflictDialog().hidden).toBe(true);
    expect(patches).toHaveLength(1);
    // Their element Feedback is shown: a Pin and no Area_Highlight.
    expect(storedArea("f1")).toBeNull();
    expect(storedPin("f1")).not.toBeNull();

    // The next edit starts from their Markup and version.
    respond = (id, patch) => Promise.resolve({ ok: true, data: applied(dto(id), patch) });
    requests.edit("f1");
    actionButton("edit-save").click();
    await vi.waitFor(() => expect(patches).toHaveLength(2));
    expect(patches[1]![1].anchor).toEqual(anchor("theirs"));
    expect(patches[1]![1].expectedMarkupVersion).toBe(9);
  });

  it('"Keep mine" resends with the 409 version; a second conflict shows the dialog again', async () => {
    let version = 4;
    respond = () => conflictWith(dto("f1", { area: null, markupVersion: ++version }));
    const { patches } = await editAndSave();
    expect(patches[0]![1].expectedMarkupVersion).toBe(3);

    conflictButton(CONFLICT_TEXT.keepMine).click();
    expect(patches).toHaveLength(2);
    expect(patches[1]![1]).toEqual({ ...patches[0]![1], expectedMarkupVersion: 5 });
    // The resend conflicts again: the dialog shows again and nothing is retried on its own.
    await vi.waitFor(() => expect(conflictDialog().hidden).toBe(false));
    await flush();
    expect(patches).toHaveLength(2);

    respond = (id, patch) => Promise.resolve({ ok: true, data: applied(dto(id), patch) });
    conflictButton(CONFLICT_TEXT.keepMine).click();
    expect(patches).toHaveLength(3);
    expect(patches[2]![1].expectedMarkupVersion).toBe(6);
    await vi.waitFor(() => expect(storedArea("f1")).not.toBeNull());
    expect(conflictDialog().hidden).toBe(true);
  });
});

describe("listener cleanup (Req 12.2)", () => {
  it("leaves no tool listener or surface after Review_Mode off and destroy, with an edit and a conflict open", async () => {
    hostDiv("card");
    const target = hostDiv("target", 300, 400);
    const seen = vi.fn();
    target.addEventListener("click", seen);
    const listeners = trackPageListeners();
    respond = () => conflictWith(dto("f1", { area: null, markupVersion: 9 }));
    const { h, requests, patches } = await start([dto("f1")]);
    const offSet = listeners.live();

    h.enable();
    requests.edit("f1");
    expect(inShadow(`.${PAINT_SURFACE_CLASS}`)).not.toBeNull();
    actionButton("edit-save").click();
    await vi.waitFor(() => expect(conflictDialog().hidden).toBe(false));

    h.disable();
    expect(listeners.live()).toEqual(offSet);
    expect(inShadow(`.${PAINT_SURFACE_CLASS}`)).toBeNull();
    expect(conflictDialog().hidden).toBe(true);
    expect(storedArea("f1")).not.toBeNull();
    expect(click(target).defaultPrevented).toBe(false);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(patches).toHaveLength(1);

    h.enable();
    requests.edit("f1");
    key(document.body, "b");
    h.destroy();
    handle = null;
    expect(listeners.live()).toEqual([]);
    expect(document.querySelector(UI_ROOT_TAG)).toBeNull();
    expect(click(target).defaultPrevented).toBe(false);
    expect(seen).toHaveBeenCalledTimes(2);
  });
});
