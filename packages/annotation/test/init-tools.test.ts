// annotation-tools wiring in initAnnotation (task 9.5; Req 1.7, 9.1, 12.2, 16.10, 17.1, 17.11,
// 19.5). The UiRoot's shadow root is closed, so the test captures it when initAnnotation attaches it.
import type { Anchor, AreaV1, FeedbackDTO } from "@pinpoint/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInPagePanel, initAnnotation, type AnnotationHandle } from "../src";
import type { ApiClient, MarkupStateItem, PanelHost } from "../src/hosts";
import { PANEL_MARKUP_TEXT } from "../src/in-page-panel";
import { COMPOSER_CLASS, PAINT_SURFACE_CLASS, TOOLBAR_CLASS } from "../src/styles";
import { testHosts } from "./helpers/hosts";

const PROJECT_ID = "6f1c1d3e-2a4b-4c5d-8e9f-0a1b2c3d4e5f";
const PAGE = "https://example.test/page";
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

const area: AreaV1 = {
  version: 1,
  box: [0.1, 0.1, 0.5, 0.5],
  shape: [[0.1, 0.1, 0.6, 0.1, 0.6, 0.6]],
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
    anchor: anchor(`${id}-primary`),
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

/** A Group with an Area on the Primary_Item and a second item that is not on the page. */
const groupFeedback = () =>
  dto("f1", {
    area,
    group: { version: 1, items: [{ anchor: anchor("missing"), area: null }] },
    markupEditedAt: "2026-02-01T10:00:00.000Z",
  });

function hostDiv(id: string): HTMLDivElement {
  const node = document.body.appendChild(document.createElement("div"));
  node.id = id;
  node.textContent = id;
  node.getBoundingClientRect = () =>
    ({
      left: 10,
      top: 20,
      width: 200,
      height: 100,
      x: 10,
      y: 20,
      right: 210,
      bottom: 120,
      toJSON: () => ({}),
    }) as DOMRect;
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

function start(overrides: { api?: Partial<ApiClient>; panel?: PanelHost } = {}): AnnotationHandle {
  const hosts = testHosts();
  const api = { ...hosts.api, ...overrides.api } as ApiClient;
  handle = initAnnotation({
    projectId: PROJECT_ID,
    ...hosts,
    api,
    panel: overrides.panel ?? hosts.panel,
    document,
  });
  return handle;
}

const visibleToolbar = () => {
  const bar = shadow.querySelector<HTMLElement>(`.${TOOLBAR_CLASS}`);
  return bar !== null && !bar.hidden;
};

beforeEach(() => {
  vi.spyOn(Element.prototype, "attachShadow").mockImplementation(function (
    this: Element,
    init: ShadowRootInit,
  ) {
    shadow = originalAttachShadow.call(this, init);
    return shadow;
  });
  // jsdom has no canvas; the PaintLayer then positions its canvases and draws nothing.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});

afterEach(() => {
  handle?.destroy();
  handle = null;
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("tools in Review_Mode", () => {
  it("shows the toolbar while on and mounts the PaintSurface only for a painting tool", () => {
    const h = start();
    expect(visibleToolbar()).toBe(false);
    h.enable();
    expect(visibleToolbar()).toBe(true);
    expect(shadow.querySelector(`.${PAINT_SURFACE_CLASS}`)).toBeNull();
    expect(key(document.body, "b").defaultPrevented).toBe(true);
    expect(shadow.querySelector(`.${PAINT_SURFACE_CLASS}`)).not.toBeNull();
    const areaButton = shadow.querySelector(`.${TOOLBAR_CLASS} button[data-tool="area"]`);
    expect(areaButton?.getAttribute("aria-pressed")).toBe("true");
  });

  it("removes the surface and leaves host clicks alone after Review_Mode off (Req 1.7, 12.2)", () => {
    const h = start();
    const target = hostDiv("target");
    const seen = vi.fn();
    target.addEventListener("click", seen);
    h.enable();
    key(document.body, "b");
    h.disable();
    expect(shadow.querySelector(`.${PAINT_SURFACE_CLASS}`)).toBeNull();
    expect(visibleToolbar()).toBe(false);
    expect(click(target).defaultPrevented).toBe(false);
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it("routes element selections into the Group while the toggle is on (Req 16.2)", () => {
    const h = start();
    const a = hostDiv("a");
    const b = hostDiv("b");
    h.enable();
    key(document.body, "g");
    click(a);
    click(b);
    const composer = shadow.querySelector<HTMLElement>(`.${COMPOSER_CLASS}`);
    expect(composer === null || composer.hidden).toBe(true);
    const items = shadow.querySelectorAll('[aria-label="Grouped items"] li');
    expect([...items].map((li) => li.querySelector("span")?.textContent)).toEqual([
      "Item 1: Element",
      "Item 2: Element",
    ]);
  });

  it("opens the Composer for a click with the toggle off, as in the mvp", () => {
    const h = start();
    const a = hostDiv("a");
    h.enable();
    click(a);
    const composer = shadow.querySelector<HTMLElement>(`.${COMPOSER_CLASS}`);
    expect(composer).not.toBeNull();
    expect(composer!.hidden).toBe(false);
  });
});

describe("PanelHost Markup members", () => {
  it("reports Markup state and subscribes to edit and item reattach requests", async () => {
    hostDiv("f1-primary");
    const states: MarkupStateItem[][] = [];
    const unsubscribed: string[] = [];
    const hosts = testHosts();
    const panel: PanelHost = {
      ...hosts.panel,
      notifyMarkupState: (items) => states.push(items),
      onMarkupEditRequested: () => () => unsubscribed.push("edit"),
      onItemReattachRequested: () => () => unsubscribed.push("item"),
    };
    const h = start({
      api: { listPageFeedback: () => Promise.resolve({ ok: true, data: [groupFeedback()] }) },
      panel,
    });
    h.setPageUrl(PAGE);
    await flush();
    expect(states.at(-1)).toEqual([{ feedbackId: "f1", moved: false, groupItemsLocated: [false] }]);
    h.destroy();
    expect(unsubscribed.sort()).toEqual(["edit", "item"]);
  });
});

describe("In_Page_Panel Markup indicators", () => {
  async function openThread(api: Partial<ApiClient>) {
    hostDiv("f1-primary");
    const hosts = testHosts();
    const panel = createInPagePanel({ api: hosts.api });
    const h = start({
      api: {
        listPageFeedback: () => Promise.resolve({ ok: true, data: [groupFeedback()] }),
        ...api,
      },
      panel,
    });
    h.setPageUrl(PAGE);
    await flush();
    panel.openThread("f1");
    await flush();
    const details = () =>
      shadow.querySelector<HTMLElement>("#pp-panel-thread-title")!.parentElement!;
    return { h, details };
  }

  const texts = (root: Element, selector: string) =>
    [...root.querySelectorAll(selector)].map((n) => n.textContent);

  it("shows Area, Group, Markup edited and per-item Unlocated with Reattach", async () => {
    const { details } = await openThread({
      patchMarkup: () => Promise.resolve({ ok: false, kind: "server", message: "x" }),
    });
    const root = details();
    expect(texts(root, "[data-markup]")).toEqual(
      expect.arrayContaining([
        PANEL_MARKUP_TEXT.area,
        PANEL_MARKUP_TEXT.group(2),
        expect.stringContaining(PANEL_MARKUP_TEXT.markupEdited),
      ]),
    );
    const item2 = root.querySelector('[data-item-index="1"]')!;
    expect(item2.textContent).toContain("Unlocated");
    expect(texts(item2, "button")).toEqual([PANEL_MARKUP_TEXT.reattachItem(2)]);
    expect(root.querySelector('[data-item-index="0"]')!.textContent).not.toContain("Unlocated");
  });

  it("offers Edit markup only while Review_Mode is on and patchMarkup exists (Req 17.1)", async () => {
    const withPatch = await openThread({
      patchMarkup: () => Promise.resolve({ ok: false, kind: "server", message: "x" }),
    });
    const editButtons = () =>
      texts(withPatch.details(), "button").filter((t) => t === PANEL_MARKUP_TEXT.editMarkup);
    expect(editButtons()).toEqual([]);
    withPatch.h.enable();
    expect(editButtons()).toEqual([PANEL_MARKUP_TEXT.editMarkup]);
    withPatch.h.destroy();
    document.body.replaceChildren();

    const without = await openThread({});
    without.h.enable();
    expect(texts(without.details(), "button")).not.toContain(PANEL_MARKUP_TEXT.editMarkup);
    expect(texts(without.details(), "button")).not.toContain(PANEL_MARKUP_TEXT.reattachItem(2));
  });
});
