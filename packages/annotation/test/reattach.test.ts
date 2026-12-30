// Reattach flow basics (Req 28.3, 28.4, 28.6, 28.7, 28.9). Fuller reattach coverage is task 14.17.
import type { Anchor, FeedbackDTO } from "@pinpoint/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initAnnotation, type AnnotationHandle } from "../src";
import type { ApiResult, FeedbackChangeEvent, PanelFeedbackItem } from "../src/hosts";
import { REATTACH_TEXT, REATTACH_TIMEOUT_MS, withTimeout } from "../src/reattach";
import { NOTICE_CLASS, REATTACH_INDICATOR_CLASS } from "../src/styles";
import { testHosts } from "./helpers/hosts";

const PROJECT_ID = "6f1c1d3e-2a4b-4c5d-8e9f-0a1b2c3d4e5f";
const PAGE_URL = "https://example.test/";
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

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

function feedback(id: string, createdAt: string, anchor: unknown = anchorFor(id)): FeedbackDTO {
  return {
    id,
    projectId: PROJECT_ID,
    pageId: "page",
    canonicalUrl: PAGE_URL,
    authorId: "u",
    authorName: "U",
    title: `Title ${id}`,
    body: "Body",
    category: "Other",
    status: "Open",
    anchor,
    createdAt,
    resolvedAt: null,
    priority: "None",
    environment: null,
    // Day of the month of `createdAt`: 1, 2, 3, ... in creation order.
    pinNumber: Number(createdAt.slice(8, 10)),
    contentVersion: 1,
    editedAt: null,
  };
}

const originalAttachShadow = Element.prototype.attachShadow;
let shadow: ShadowRoot;
let handle: AnnotationHandle | null = null;

beforeEach(() => {
  vi.spyOn(Element.prototype, "attachShadow").mockImplementation(function (
    this: Element,
    init: ShadowRootInit,
  ) {
    shadow = originalAttachShadow.call(this, init);
    return shadow;
  });
  // "a" is on the page; "b" is Unlocated_Feedback; "c" is where "b" gets reattached.
  for (const id of ["a", "c"]) {
    const button = document.createElement("button");
    button.id = id;
    document.body.appendChild(button);
  }
});

afterEach(() => {
  handle?.destroy();
  handle = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

async function setup(reattach: (id: string, anchor: Anchor) => Promise<ApiResult<FeedbackDTO>>) {
  const hosts = testHosts();
  const lists: PanelFeedbackItem[][] = [];
  const modes: [boolean, string | undefined][] = [];
  const changes: FeedbackChangeEvent[] = [];
  const calls: [string, Anchor][] = [];
  let requestReattach: (id: string) => void = () => {};
  hosts.api.listPageFeedback = () =>
    Promise.resolve({
      ok: true,
      data: [feedback("a", "2026-01-01T00:00:00.000Z"), feedback("b", "2026-01-02T00:00:00.000Z")],
    });
  hosts.api.reattach = (id, anchor) => {
    calls.push([id, anchor]);
    return reattach(id, anchor);
  };
  hosts.api.createFeedback = vi.fn(hosts.api.createFeedback);
  hosts.panel.showFeedbackList = (items) => void lists.push(items);
  hosts.panel.notifyReviewMode = (on, id) => void modes.push([on, id]);
  hosts.panel.notifyFeedbackChanged = (ev) => void changes.push(ev);
  hosts.panel.onReattachRequested = (cb) => {
    requestReattach = cb;
    return () => {};
  };
  handle = initAnnotation({ projectId: PROJECT_ID, ...hosts, document });
  handle.setPageUrl(PAGE_URL);
  await flush();
  const last = () => lists[lists.length - 1]!.map((i) => [i.feedback.id, i.pinNumber, i.located]);
  return { hosts, lists, last, modes, changes, calls, start: (id: string) => requestReattach(id) };
}

const indicator = () => shadow.querySelector<HTMLElement>(`.${REATTACH_INDICATOR_CLASS}`)!;
const notice = () => shadow.querySelector<HTMLElement>(`.${NOTICE_CLASS}`)!;
const click = (id: string) =>
  document
    .getElementById(id)!
    .dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
const escape = () =>
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

describe("reattach flow", () => {
  it("shows the indicator and reattaches with only the Anchor, keeping the Pin number", async () => {
    const t = await setup((id, anchor) =>
      Promise.resolve({ ok: true, data: feedback(id, "2026-01-02T00:00:00.000Z", anchor) }),
    );
    expect(t.last()).toEqual([
      ["a", 1, true],
      ["b", 2, false],
    ]);
    t.start("b");
    expect(t.modes).toEqual([[true, "b"]]);
    expect(indicator().hidden).toBe(false);
    expect(indicator().textContent).toBe(REATTACH_TEXT.indicator("Title b"));

    click("c");
    expect(t.calls.map(([id, anchor]) => [id, anchor.selector])).toEqual([["b", "button#c"]]);
    await flush();
    expect(t.hosts.api.createFeedback).not.toHaveBeenCalled();
    expect(t.last()).toEqual([
      ["a", 1, true],
      ["b", 2, true],
    ]);
    expect(t.modes).toEqual([
      [true, "b"],
      [false, undefined],
    ]);
    expect(t.changes).toEqual([{ kind: "reattached", feedbackId: "b" }]);
    expect(indicator().hidden).toBe(true);
  });

  it("keeps the badge and stays in reattach mode when the API rejects it", async () => {
    const t = await setup(() =>
      Promise.resolve({ ok: false, kind: "server", message: "Server error." }),
    );
    t.start("b");
    click("c");
    await flush();
    expect(t.last()).toEqual([
      ["a", 1, true],
      ["b", 2, false],
    ]);
    expect(t.modes).toEqual([[true, "b"]]);
    expect(notice().getAttribute("data-tone")).toBe("error");
    expect(notice().textContent).toBe(REATTACH_TEXT.failed("Server error."));
    expect(indicator().hidden).toBe(false);
    expect(t.changes).toEqual([]);

    // Another element can be selected, then Escape leaves without a further request.
    click("c");
    await flush();
    expect(t.calls).toHaveLength(2);
    escape();
    expect(t.modes).toEqual([
      [true, "b"],
      [false, undefined],
    ]);
    expect(t.calls).toHaveLength(2);
  });

  it("Escape leaves reattach mode without a request", async () => {
    const t = await setup(() => Promise.resolve({ ok: false, kind: "server", message: "x" }));
    t.start("b");
    escape();
    expect(t.calls).toEqual([]);
    expect(t.modes).toEqual([
      [true, "b"],
      [false, undefined],
    ]);
    expect(indicator().hidden).toBe(true);
    expect(t.last()[1]).toEqual(["b", 2, false]);
  });

  it("ignores reattach requests for located or unknown Feedback", async () => {
    const t = await setup(() => Promise.resolve({ ok: false, kind: "server", message: "x" }));
    t.start("a");
    t.start("missing");
    expect(t.modes).toEqual([]);
    expect(indicator().hidden).toBe(true);
  });
});

describe("withTimeout", () => {
  it("resolves to a timeout result after 10 seconds without a response", async () => {
    vi.useFakeTimers();
    const results: ApiResult<FeedbackDTO>[] = [];
    void withTimeout(new Promise<ApiResult<FeedbackDTO>>(() => {}), REATTACH_TIMEOUT_MS).then(
      (r) => void results.push(r),
    );
    await vi.advanceTimersByTimeAsync(REATTACH_TIMEOUT_MS - 1);
    expect(results).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(results).toEqual([{ ok: false, kind: "timeout", message: REATTACH_TEXT.timeout }]);
  });
});
