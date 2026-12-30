// Recreate_Mode `scroll.to` handling in initAnnotation (Req 4.6, 4.7, 4.9).
import type { Anchor, FeedbackDTO } from "@pinpoint/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clampScroll, initAnnotation, type AnnotationHandle } from "../src";
import type { PanelHost, ScrollRequest } from "../src/hosts";
import { PIN_ACTIVE_CLASS, PIN_CLASS } from "../src/styles";
import { memoryStorage, testApi, testAuth } from "./helpers/hosts";

const PROJECT_ID = "6f1c1d3e-2a4b-4c5d-8e9f-0a1b2c3d4e5f";
const PAGE_URL = "https://example.test/";
const originalAttachShadow = Element.prototype.attachShadow;

function feedback(id: string, pinNumber: number): FeedbackDTO {
  const anchor: Anchor = {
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
    anchor,
    createdAt: `2026-01-0${pinNumber}T10:00:00.000Z`,
    resolvedAt: null,
    priority: "None",
    environment: null,
    pinNumber,
    contentVersion: 1,
    editedAt: null,
  };
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

let shadow: ShadowRoot;
let handle: AnnotationHandle | null = null;

/** A Bridge-like PanelHost that records `scroll.applied` and lets the test send `scroll.to`. */
function bridgeLikePanel() {
  let onScroll: ((r: ScrollRequest) => void) | null = null;
  const applied: string[] = [];
  const panel: PanelHost = {
    kind: "bridge",
    showFeedbackList: () => {},
    openThread: () => {},
    onThreadSelected: () => () => {},
    onReattachRequested: () => () => {},
    onReviewModeRequested: () => () => {},
    notifyReviewMode: () => {},
    notifyFeedbackChanged: () => {},
    onScrollRequested: (cb) => {
      onScroll = cb;
      return () => {
        onScroll = null;
      };
    },
    notifyScrollApplied: (id) => void applied.push(id),
  };
  return { panel, applied, send: (r: ScrollRequest) => onScroll?.(r) };
}

function setup() {
  // "a" exists in the page; "b" is Unlocated_Feedback.
  const items = [feedback("a", 1), feedback("b", 2)];
  const api = {
    ...testApi(),
    listPageFeedback: () => Promise.resolve({ ok: true as const, data: items }),
  };
  const bridge = bridgeLikePanel();
  handle = initAnnotation({
    projectId: PROJECT_ID,
    auth: testAuth(),
    api,
    storage: memoryStorage(),
    panel: bridge.panel,
    document,
  });
  return bridge;
}

const activePins = () =>
  [...shadow.querySelectorAll(`.${PIN_CLASS}.${PIN_ACTIVE_CLASS}`)].map((p) =>
    p.getAttribute("data-feedback-id"),
  );

beforeEach(() => {
  document.body.innerHTML = '<button id="a">A</button>';
  Element.prototype.attachShadow = function (init) {
    shadow = originalAttachShadow.call(this, { ...init, mode: "open" });
    return shadow;
  };
  // jsdom has no layout: give the page a scrollable range of 1000 × 3000 CSS pixels.
  Object.defineProperty(document.documentElement, "scrollWidth", {
    configurable: true,
    get: () => window.innerWidth + 1000,
  });
  Object.defineProperty(document.documentElement, "scrollHeight", {
    configurable: true,
    get: () => window.innerHeight + 3000,
  });
});

afterEach(() => {
  handle?.destroy();
  handle = null;
  Element.prototype.attachShadow = originalAttachShadow;
  delete (document.documentElement as unknown as Record<string, unknown>).scrollWidth;
  delete (document.documentElement as unknown as Record<string, unknown>).scrollHeight;
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("clampScroll", () => {
  it("keeps a position inside the range and clamps one outside it", () => {
    expect(clampScroll({ x: 10, y: 20 }, { maxX: 100, maxY: 100 })).toEqual({ x: 10, y: 20 });
    expect(clampScroll({ x: 500, y: 9_000_000 }, { maxX: 100, maxY: 2000 })).toEqual({
      x: 100,
      y: 2000,
    });
    expect(clampScroll({ x: -5, y: 50 }, { maxX: -20, maxY: 0 })).toEqual({ x: 0, y: 0 });
  });
});

describe("scroll.to", () => {
  it("scrolls to the clamped position, highlights without scrollIntoView, then reports", async () => {
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const scrollIntoView = vi.fn();
    (document.getElementById("a") as HTMLElement).scrollIntoView = scrollIntoView;
    const { applied, send } = setup();
    handle!.setPageUrl(PAGE_URL);
    await flush();

    send({ feedbackId: "a", scrollX: 400, scrollY: 9_000_000 });
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith(400, 3000);
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(activePins()).toEqual(["a"]);
    expect(applied).toEqual(["a"]);
  });

  it("applies the scroll but activates no Pin for Unlocated_Feedback", async () => {
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const { applied, send } = setup();
    handle!.setPageUrl(PAGE_URL);
    await flush();

    send({ feedbackId: "b", scrollX: 0, scrollY: 120 });
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith(0, 120);
    expect(activePins()).toEqual([]);
    expect(applied).toEqual(["b"]);
  });

  it("waits for the Page's Feedback to load before highlighting and reporting", async () => {
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const { applied, send } = setup();
    send({ feedbackId: "a", scrollX: 10, scrollY: 20 });
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith(10, 20);
    expect(applied).toEqual([]);

    handle!.setPageUrl(PAGE_URL);
    await flush();
    expect(activePins()).toEqual(["a"]);
    expect(applied).toEqual(["a"]);
  });
});
