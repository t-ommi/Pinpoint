// Reattach behavior through initAnnotation and the In_Page_Panel (Req 25.9, 28.3, 28.4, 28.6,
// 28.7, 28.9). The UiRoot's shadow root is closed, so the test captures it when initAnnotation
// attaches it.
import { parseAnchorValue, type Anchor, type FeedbackDTO } from "@pinpoint/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInPagePanel, initAnnotation, type AnnotationHandle } from "../src";
import type { ApiErrorKind, ApiResult, ThreadDTO } from "../src/hosts";
import { PANEL_TEXT, type InPagePanel } from "../src/in-page-panel";
import { REATTACH_TEXT, REATTACH_TIMEOUT_MS } from "../src/reattach";
import {
  NOTICE_CLASS,
  PANEL_ITEM_CLASS,
  PANEL_TOGGLE_CLASS,
  PANEL_UNLOCATED_CLASS,
  PIN_ACTIVE_CLASS,
  PIN_CLASS,
  REATTACH_INDICATOR_CLASS,
} from "../src/styles";
import { memoryStorage, testApi, testAuth } from "./helpers/hosts";

const PROJECT_ID = "6f1c1d3e-2a4b-4c5d-8e9f-0a1b2c3d4e5f";
const PAGE_URL = "https://example.test/";
/** An HTML-like title must reach the DOM as text only. */
const HTML_TITLE = '<img src=x onerror="alert(1)"><b>Bold</b>';
const FAILURE_KINDS: readonly ApiErrorKind[] = [
  "unauthorized",
  "forbidden",
  "not_found",
  "validation",
  "conflict",
  "rate_limited",
  "server",
  "network",
  "timeout",
];
const originalAttachShadow = Element.prototype.attachShadow;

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

function feedback(id: string, overrides: Partial<FeedbackDTO> = {}): FeedbackDTO {
  return {
    id,
    projectId: PROJECT_ID,
    pageId: "page",
    canonicalUrl: PAGE_URL,
    authorId: "u1",
    authorName: "Ada",
    title: `Title ${id}`,
    body: `Body ${id}`,
    category: "Bug",
    status: "Open",
    anchor: anchorFor(id),
    createdAt: "2026-01-01T10:00:00.000Z",
    resolvedAt: null,
    priority: "None",
    environment: null,
    pinNumber: 1,
    contentVersion: 1,
    editedAt: null,
    ...overrides,
  };
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

let shadow: ShadowRoot;
let handle: AnnotationHandle | null = null;

type ReattachImpl = (id: string, anchor: Anchor) => Promise<ApiResult<FeedbackDTO>>;

function setup(reattachImpl: ReattachImpl) {
  // "a" is located (Pin 1); "b" is Unlocated_Feedback (Pin 2); "c" is where "b" gets reattached.
  const items = [
    feedback("a"),
    feedback("b", { title: HTML_TITLE, createdAt: "2026-01-02T10:00:00.000Z", pinNumber: 2 }),
  ];
  const api = {
    listPageFeedback: vi.fn(() => Promise.resolve({ ok: true as const, data: items })),
    createFeedback: vi.fn(),
    reattach: vi.fn(reattachImpl),
    getThread: vi.fn((id: string): Promise<ApiResult<ThreadDTO>> =>
      Promise.resolve({
        ok: true,
        data: { feedback: items.find((f) => f.id === id) ?? feedback(id), replies: [] },
      }),
    ),
    createReply: vi.fn(),
    setStatus: vi.fn(),
    getMyRole: vi.fn(() =>
      Promise.resolve({
        ok: true as const,
        data: { role: "Member" as const, userId: "u-test" },
      }),
    ),
  };
  const panel: InPagePanel = createInPagePanel({ api: { ...testApi(), ...api } });
  const notifyReviewMode = vi.spyOn(panel, "notifyReviewMode");
  const notifyFeedbackChanged = vi.spyOn(panel, "notifyFeedbackChanged");
  handle = initAnnotation({
    projectId: PROJECT_ID,
    auth: testAuth(),
    api: api as never,
    storage: memoryStorage(),
    panel,
    document,
  });
  return { api, panel, notifyReviewMode, notifyFeedbackChanged };
}

const q = <E extends Element = HTMLElement>(sel: string) => shadow.querySelector<E>(sel);
const qa = <E extends Element = HTMLElement>(sel: string) => [...shadow.querySelectorAll<E>(sel)];
const indicator = () => q(`.${REATTACH_INDICATOR_CLASS}`)!;
const notice = () => q(`.${NOTICE_CLASS}`)!;
const unlocatedBadges = () => qa(`.${PANEL_UNLOCATED_CLASS}`);
const pins = () => qa<HTMLButtonElement>(`.${PIN_CLASS}`);
const pinFor = (id: string) => q<HTMLButtonElement>(`.${PIN_CLASS}[data-feedback-id="${id}"]`);
const composerOpen = () => qa('[role="dialog"]').some((d) => !d.hidden);
const itemButton = (id: string) =>
  qa<HTMLButtonElement>(`.${PANEL_ITEM_CLASS}`).find((b) => b.dataset.feedbackId === id)!;
const buttonByText = (text: string) =>
  qa<HTMLButtonElement>("button").find((b) => b.textContent === text && !b.closest("[hidden]"));
const click = (id: string) =>
  document
    .getElementById(id)!
    .dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, clientX: 5 }),
    );
const escape = () =>
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

/** Loads the Page, opens the panel and the thread of "b". */
async function openUnlocatedThread() {
  handle!.setPageUrl(PAGE_URL);
  await flush();
  q<HTMLButtonElement>(`.${PANEL_TOGGLE_CLASS}`)!.click();
  await flush();
  itemButton("b").click();
  await flush();
}

/** Opens the thread of "b" and selects "Reattach to an element". */
async function startReattach() {
  await openUnlocatedThread();
  buttonByText(PANEL_TEXT.reattach)!.click();
}

beforeEach(() => {
  document.body.replaceChildren();
  for (const id of ["a", "c"]) {
    const button = document.createElement("button");
    button.id = id;
    document.body.appendChild(button);
  }
  vi.spyOn(Element.prototype, "attachShadow").mockImplementation(function (
    this: Element,
    init: ShadowRootInit,
  ) {
    shadow = originalAttachShadow.call(this, init);
    return shadow;
  });
});

afterEach(() => {
  handle?.destroy();
  handle = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("entering reattach mode (Req 28.3)", () => {
  it("shows an indicator with the Feedback title as text and reports reattach mode", async () => {
    const t = setup(() => new Promise(() => {}));
    await startReattach();
    expect(t.notifyReviewMode.mock.calls).toEqual([[true, "b"]]);
    expect(indicator().hidden).toBe(false);
    expect(indicator().textContent).toBe(REATTACH_TEXT.indicator(HTML_TITLE));
    // The title is text, not markup.
    expect(indicator().children).toHaveLength(0);
    expect(shadow.querySelector("img")).toBeNull();
  });
});

describe("selection in reattach mode (Req 28.4)", () => {
  it("opens no Composer and sends only the new Anchor", async () => {
    const t = setup(() => new Promise(() => {}));
    await startReattach();
    click("c");
    await flush();
    expect(composerOpen()).toBe(false);
    expect(t.api.createFeedback).not.toHaveBeenCalled();
    expect(t.api.reattach).toHaveBeenCalledTimes(1);
    const args = t.api.reattach.mock.calls[0]!;
    expect(args).toHaveLength(2);
    const [id, anchor] = args;
    expect(id).toBe("b");
    // The strict Anchor schema rejects any field beyond the Anchor's own.
    expect(parseAnchorValue(anchor).ok).toBe(true);
    expect(Object.keys(anchor).sort()).toEqual(Object.keys(anchorFor("x")).sort());
    expect(anchor.selector).toBe("button#c");
  });
});

describe("Escape in reattach mode (Req 28.6)", () => {
  it("turns Review_Mode off without a request and keeps the Unlocated badge", async () => {
    const t = setup(() => new Promise(() => {}));
    await startReattach();
    escape();
    await flush();
    expect(t.api.reattach).not.toHaveBeenCalled();
    expect(t.notifyReviewMode.mock.calls).toEqual([[true, "b"], [false]]);
    expect(indicator().hidden).toBe(true);
    expect(unlocatedBadges().length).toBeGreaterThan(0);
    expect(pinFor("b")).toBeNull();
    expect(t.notifyFeedbackChanged).not.toHaveBeenCalled();
  });
});

describe("confirmed reattach (Req 28.7)", () => {
  it("removes the Unlocated badge and renders the Pin with the same number", async () => {
    const t = setup((id, anchor) =>
      Promise.resolve({
        ok: true,
        data: feedback(id, {
          title: HTML_TITLE,
          createdAt: "2026-01-02T10:00:00.000Z",
          pinNumber: 2,
          anchor,
        }),
      }),
    );
    await startReattach();
    expect(unlocatedBadges().length).toBeGreaterThan(0);
    expect(pinFor("b")).toBeNull();
    click("c");
    await flush();

    expect(unlocatedBadges()).toEqual([]);
    expect(pinFor("b")?.textContent).toContain("2");
    expect(pinFor("a")?.textContent).toContain("1");
    expect(t.notifyReviewMode.mock.calls).toEqual([[true, "b"], [false]]);
    expect(t.notifyFeedbackChanged.mock.calls).toEqual([[{ kind: "reattached", feedbackId: "b" }]]);
    expect(indicator().hidden).toBe(true);
    expect(buttonByText(PANEL_TEXT.reattach)).toBeUndefined();
    expect(composerOpen()).toBe(false);
  });
});

describe("failed reattach (Req 28.9)", () => {
  const expectStillReattaching = (t: ReturnType<typeof setup>) => {
    expect(t.notifyReviewMode.mock.calls).toEqual([[true, "b"]]);
    expect(indicator().hidden).toBe(false);
    expect(unlocatedBadges().length).toBeGreaterThan(0);
    expect(pinFor("b")).toBeNull();
    expect(notice().hidden).toBe(false);
    expect(notice().getAttribute("data-tone")).toBe("error");
    expect(t.notifyFeedbackChanged).not.toHaveBeenCalled();
  };

  it.each(FAILURE_KINDS)("keeps reattach mode after a %s failure", async (kind) => {
    const t = setup(() => Promise.resolve({ ok: false, kind, message: `Failed: ${kind}.` }));
    await startReattach();
    click("c");
    await flush();
    expectStillReattaching(t);
    expect(notice().textContent).toBe(REATTACH_TEXT.failed(`Failed: ${kind}.`));
    // Another element can still be selected.
    click("c");
    await flush();
    expect(t.api.reattach).toHaveBeenCalledTimes(2);
  });

  it("keeps reattach mode after a rejected request", async () => {
    const t = setup(() => Promise.reject(new Error("offline")));
    await startReattach();
    click("c");
    await flush();
    expectStillReattaching(t);
  });

  it("keeps reattach mode when no response arrives within 10 seconds", async () => {
    const t = setup(() => new Promise(() => {}));
    await startReattach();
    vi.useFakeTimers();
    click("c");
    await vi.advanceTimersByTimeAsync(REATTACH_TIMEOUT_MS - 1);
    expect(notice().hidden).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expectStillReattaching(t);
    expect(notice().textContent).toBe(REATTACH_TEXT.failed(REATTACH_TEXT.timeout));
    // A late answer is not waited for: the next selection sends a new request.
    click("c");
    expect(t.api.reattach).toHaveBeenCalledTimes(2);
  });
});

describe("selecting an Unlocated thread (Req 25.9)", () => {
  it("leaves the window scroll and the Pins unchanged", async () => {
    const scrollIntoView = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoView;
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    try {
      setup(() => new Promise(() => {}));
      handle!.setPageUrl(PAGE_URL);
      await flush();
      const snapshot = () =>
        pins().map((p) => [p.dataset.feedbackId, p.textContent, p.className, p.style.cssText]);
      const before = snapshot();
      const scroll = [window.scrollX, window.scrollY];
      await openUnlocatedThread();
      expect(scrollIntoView).not.toHaveBeenCalled();
      expect(scrollTo).not.toHaveBeenCalled();
      expect([window.scrollX, window.scrollY]).toEqual(scroll);
      expect(snapshot()).toEqual(before);
      expect(qa(`.${PIN_ACTIVE_CLASS}`)).toEqual([]);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });
});
