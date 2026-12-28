// In_Page_Panel through initAnnotation (Req 19.1, 19.5 to 19.8, 25.4, 25.9, 27.4 to 27.6, 28.1,
// 28.2, 29.1 to 29.3, 29.8). The UiRoot's shadow root is closed, so the test captures it when
// initAnnotation attaches it.
import {
  CATEGORIES,
  STATUSES,
  type Anchor,
  type FeedbackDTO,
  type ReplyDTO,
  type Role,
  type Status,
} from "@pinpoint/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInPagePanel, initAnnotation, UNLOCATED_LABEL, type AnnotationHandle } from "../src";
import type { ApiClient, ApiResult, ThreadDTO } from "../src/hosts";
import { mountInPagePanel, PANEL_TEXT, POLL_INTERVAL_MS } from "../src/in-page-panel";
import {
  INTERACTIVE_CLASS,
  PANEL_ITEM_CLASS,
  PANEL_TOGGLE_CLASS,
  PANEL_UNLOCATED_CLASS,
  PIN_ACTIVE_CLASS,
  PIN_CLASS,
} from "../src/styles";
import { createUiRoot } from "../src/ui-root";
import { memoryStorage, testAuth, testPanel } from "./helpers/hosts";

const PROJECT_ID = "6f1c1d3e-2a4b-4c5d-8e9f-0a1b2c3d4e5f";
const PAGE_URL = "https://example.test/";
const [OPEN, IN_PROGRESS] = STATUSES;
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
    status: OPEN,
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

function reply(id: string, body: string, createdAt: string): ReplyDTO {
  return {
    id,
    feedbackId: "a",
    authorId: "u2",
    authorName: "Bo",
    body,
    contentVersion: 1,
    editedAt: null,
    createdAt,
  };
}

type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void };
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

const fail = <T>(kind: "server" | "network" = "server"): ApiResult<T> => ({
  ok: false,
  kind,
  message: "boom",
});

interface Setup {
  role?: Role;
  list?: () => Promise<ApiResult<FeedbackDTO[]>>;
  thread?: (id: string) => Promise<ApiResult<ThreadDTO>>;
}

let shadow: ShadowRoot;
let handle: AnnotationHandle | null = null;
let api: ApiClient & { [K in keyof ApiClient]: ReturnType<typeof vi.fn> };

function setup(options: Setup = {}) {
  const items = [
    feedback("a"),
    feedback("b", { createdAt: "2026-01-02T10:00:00.000Z", category: "Design" }),
  ];
  api = {
    listPageFeedback: vi.fn(options.list ?? (() => Promise.resolve({ ok: true, data: items }))),
    createFeedback: vi.fn(),
    reattach: vi.fn(),
    getThread: vi.fn(
      options.thread ??
        ((id: string) =>
          Promise.resolve({
            ok: true,
            data: {
              feedback: items.find((f) => f.id === id) ?? feedback(id),
              replies: [
                reply("r2", "Second", "2026-01-03T10:00:00.000Z"),
                reply("r1", "<img src=x onerror=alert(1)>", "2026-01-02T10:00:00.000Z"),
              ],
            },
          })),
    ),
    createReply: vi.fn(),
    setStatus: vi.fn(),
    getMyRole: vi.fn(() =>
      Promise.resolve({ ok: true, data: { role: options.role ?? "Member", userId: "u-test" } }),
    ),
  } as never;
  const panel = createInPagePanel({ api });
  handle = initAnnotation({
    projectId: PROJECT_ID,
    auth: testAuth(),
    api,
    storage: memoryStorage(),
    panel,
    document,
  });
  return { panel, handle };
}

const q = <E extends Element = HTMLElement>(sel: string) => shadow.querySelector<E>(sel);
const qa = <E extends Element = HTMLElement>(sel: string) => [...shadow.querySelectorAll<E>(sel)];
const toggle = () => q<HTMLButtonElement>(`.${PANEL_TOGGLE_CLASS}`)!;
const itemButtons = () => qa<HTMLButtonElement>(`.${PANEL_ITEM_CLASS}`);
const buttonByText = (text: string) =>
  qa<HTMLButtonElement>("button").find((b) => b.textContent === text && !b.closest("[hidden]"));
const text = () => shadow.textContent ?? "";

async function openPanel() {
  handle!.setPageUrl(PAGE_URL);
  await flush();
  toggle().click();
  await flush();
}

beforeEach(() => {
  document.body.replaceChildren();
  // Only "a" exists in the page; "b" is Unlocated_Feedback.
  const target = document.createElement("button");
  target.id = "a";
  document.body.appendChild(target);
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

describe("mounting", () => {
  it("renders inside the UiRoot and shows nothing before a Page loads (Req 27.6)", () => {
    setup();
    expect(toggle()).not.toBeNull();
    expect(toggle().closest("section")!.hidden).toBe(true);
    expect(document.body.querySelector(`.${PANEL_TOGGLE_CLASS}`)).toBeNull();
  });

  it("takes pointer events only on the toggle and the body, not the rest of its box", () => {
    setup();
    const section = toggle().closest("section")!;
    expect(section.classList.contains(INTERACTIVE_CLASS)).toBe(false);
    expect(toggle().classList.contains(INTERACTIVE_CLASS)).toBe(true);
    expect(q("#pp-panel-body")!.classList.contains(INTERACTIVE_CLASS)).toBe(true);
  });

  it("is not mounted for other PanelHosts", () => {
    const ui = createUiRoot(document);
    expect(
      mountInPagePanel(testPanel(), {
        ui,
        loadState: () => ({ kind: "idle" }),
        retryList: () => {},
        refreshList: () => {},
        onFeedbackUpdated: () => {},
      }),
    ).toBeNull();
    ui.remove();
  });
});

describe("feedback list", () => {
  it("shows a named loading indicator, then the list with an Unlocated badge (Req 28.1, 29.1)", async () => {
    const list = deferred<ApiResult<FeedbackDTO[]>>();
    setup({ list: () => list.promise });
    handle!.setPageUrl(PAGE_URL);
    toggle().click();
    const loading = q('[role="status"][aria-label]');
    expect(loading?.getAttribute("aria-label")).toBe(PANEL_TEXT.listLoading);
    list.resolve({
      ok: true,
      data: [feedback("a"), feedback("b", { createdAt: "2026-01-02T00:00:00Z" })],
    });
    await flush();
    expect(q(`[aria-label="${PANEL_TEXT.listLoading}"]`)).toBeNull();
    const buttons = itemButtons();
    expect(buttons.map((b) => b.dataset.feedbackId)).toEqual(["a", "b"]);
    expect(buttons[0]!.querySelector(`.${PANEL_UNLOCATED_CLASS}`)).toBeNull();
    expect(buttons[1]!.querySelector(`.${PANEL_UNLOCATED_CLASS}`)?.textContent).toBe(
      UNLOCATED_LABEL,
    );
    expect(toggle().textContent).toBe("Feedback (2)");
  });

  it("shows an error with a retry control that re-sends the request (Req 29.3)", async () => {
    let calls = 0;
    setup({
      list: () =>
        Promise.resolve(
          ++calls === 1 ? fail<FeedbackDTO[]>() : { ok: true, data: [feedback("a")] },
        ),
    });
    await openPanel();
    expect(text()).toContain(PANEL_TEXT.listError);
    buttonByText(PANEL_TEXT.retry)!.click();
    await flush();
    expect(api.listPageFeedback).toHaveBeenCalledTimes(2);
    expect(itemButtons()).toHaveLength(1);
  });

  it("shows an empty state with a Start review control (Req 29.2)", async () => {
    const { panel } = setup({ list: () => Promise.resolve({ ok: true, data: [] }) });
    const requested = vi.fn();
    panel.onReviewModeRequested(requested);
    await openPanel();
    expect(text()).toContain(PANEL_TEXT.listEmpty);
    buttonByText(PANEL_TEXT.startReview)!.click();
    expect(requested).toHaveBeenCalledWith(true);
  });

  it("filters by Status and Category, including Unlocated items, and clears filters (Req 28.2, 29.8)", async () => {
    setup();
    await openPanel();
    const category = q<HTMLSelectElement>("#pp-panel-filter-category")!;
    const status = q<HTMLSelectElement>("#pp-panel-filter-status")!;
    expect([...category.options].slice(1).map((o) => o.value)).toEqual([...CATEGORIES]);
    expect([...status.options].slice(1).map((o) => o.value)).toEqual([...STATUSES]);
    category.value = "Design";
    category.dispatchEvent(new Event("change"));
    expect(itemButtons().map((b) => b.dataset.feedbackId)).toEqual(["b"]);
    status.value = IN_PROGRESS;
    status.dispatchEvent(new Event("change"));
    expect(itemButtons()).toHaveLength(0);
    expect(text()).toContain(PANEL_TEXT.filteredEmpty);
    buttonByText(PANEL_TEXT.clearFilters)!.click();
    expect(itemButtons()).toHaveLength(2);
  });
});

describe("thread view", () => {
  it("shows the Feedback and its Replies in ascending order as plain text (Req 19.1, 19.8)", async () => {
    setup();
    await openPanel();
    itemButtons()[0]!.click();
    await flush();
    const thread = text();
    for (const part of ["Title a", "Body a", "Bug", OPEN, "Ada"]) expect(thread).toContain(part);
    const replies = qa("[data-reply-id]");
    expect(replies.map((r) => r.dataset.replyId)).toEqual(["r1", "r2"]);
    expect(replies[0]!.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(shadow.querySelector("img")).toBeNull();
    expect(q("time")?.getAttribute("datetime")).toBe("2026-01-01T10:00:00.000Z");
  });

  it("marks Unlocated_Feedback in the thread and keeps the full thread (Req 28.2)", async () => {
    setup();
    await openPanel();
    itemButtons()[1]!.click();
    await flush();
    expect(text()).toContain(PANEL_TEXT.unlocatedNote);
    expect(q("#pp-panel-reply")).not.toBeNull();
    expect(qa("[data-reply-id]")).toHaveLength(2);
  });

  it("posts a Reply, refetches the thread and clears the input (Req 19.5)", async () => {
    setup();
    await openPanel();
    itemButtons()[0]!.click();
    await flush();
    api.createReply.mockResolvedValue({
      ok: true,
      data: reply("r3", "Thanks", "2026-01-04T00:00:00Z"),
    });
    const input = q<HTMLTextAreaElement>("#pp-panel-reply")!;
    input.value = "  Thanks  ";
    input.form!.dispatchEvent(new Event("submit", { cancelable: true }));
    await flush();
    expect(api.createReply).toHaveBeenCalledWith("a", "Thanks");
    expect(api.getThread).toHaveBeenCalledTimes(2);
    expect(input.value).toBe("");
  });

  it("keeps the text and adds nothing when a Reply fails, with a retry (Req 19.6, 29.3)", async () => {
    setup();
    await openPanel();
    itemButtons()[0]!.click();
    await flush();
    api.createReply.mockResolvedValue(fail("network"));
    const input = q<HTMLTextAreaElement>("#pp-panel-reply")!;
    input.value = "Keep me";
    input.form!.dispatchEvent(new Event("submit", { cancelable: true }));
    await flush();
    expect(input.value).toBe("Keep me");
    expect(text()).toContain(PANEL_TEXT.replyFailed);
    expect(qa("[data-reply-id]")).toHaveLength(2);
    buttonByText(PANEL_TEXT.retry)!.click();
    await flush();
    expect(api.createReply).toHaveBeenCalledTimes(2);
  });

  it("shows the Status as read-only text for a Reviewer (Req 20.6, 27.5)", async () => {
    setup({ role: "Reviewer" });
    await openPanel();
    itemButtons()[0]!.click();
    await flush();
    expect(q("#pp-panel-status")).toBeNull();
    expect(text()).toContain(`${PANEL_TEXT.statusLabel}: ${OPEN}`);
    expect(q("#pp-panel-reply")).not.toBeNull();
  });

  it("lets a Member change the Status and rolls back on error (Req 20.9, 27.5)", async () => {
    setup({ role: "Member" });
    await openPanel();
    itemButtons()[0]!.click();
    await flush();
    const select = q<HTMLSelectElement>("#pp-panel-status")!;
    api.setStatus.mockResolvedValueOnce(fail());
    select.value = IN_PROGRESS;
    select.dispatchEvent(new Event("change"));
    await flush();
    expect(select.value).toBe(OPEN);
    expect(text()).toContain(PANEL_TEXT.statusFailed);

    api.setStatus.mockResolvedValueOnce({ ok: true, data: feedback("a", { status: IN_PROGRESS }) });
    select.value = IN_PROGRESS;
    select.dispatchEvent(new Event("change"));
    await flush();
    expect(api.setStatus).toHaveBeenLastCalledWith("a", IN_PROGRESS);
    // The store, and so the Pin, shows the new Status.
    expect(q(`.${PIN_CLASS}`)?.getAttribute("data-status")).toBe(IN_PROGRESS satisfies Status);
  });
});

describe("thread selection (Req 25.4, 25.9)", () => {
  it("scrolls to the element and marks its Pin; Unlocated selection does neither", async () => {
    setup();
    const scroll = vi.fn();
    (document.getElementById("a") as HTMLElement).scrollIntoView = scroll;
    await openPanel();
    itemButtons()[0]!.click();
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(q(`.${PIN_CLASS}`)?.classList.contains(PIN_ACTIVE_CLASS)).toBe(true);

    buttonByText(PANEL_TEXT.back)!.click();
    itemButtons()[1]!.click();
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(qa(`.${PIN_ACTIVE_CLASS}`)).toHaveLength(0);
  });
});

describe("polling (Req 19.7)", () => {
  it("polls every 30 seconds only while visible, and destroy stops it", async () => {
    vi.useFakeTimers();
    let visibility: DocumentVisibilityState = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
    setup();
    await openPanel();
    itemButtons()[0]!.click();
    await vi.advanceTimersByTimeAsync(0);
    const threads = api.getThread.mock.calls.length;
    const lists = api.listPageFeedback.mock.calls.length;

    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    expect(api.getThread.mock.calls.length).toBe(threads + 1);
    expect(api.listPageFeedback.mock.calls.length).toBe(lists + 1);

    visibility = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 3);
    expect(api.getThread.mock.calls.length).toBe(threads + 1);

    visibility = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    expect(api.getThread.mock.calls.length).toBe(threads + 2);

    handle!.destroy();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 2);
    expect(api.getThread.mock.calls.length).toBe(threads + 2);
  });

  it("removes its document listener on destroy", async () => {
    const add = vi.spyOn(document, "addEventListener");
    setup();
    await openPanel();
    const call = add.mock.calls.find(([type]) => type === "visibilitychange");
    const signal = (call?.[2] as AddEventListenerOptions | undefined)?.signal;
    expect(signal?.aborted).toBe(false);
    handle!.destroy();
    expect(signal?.aborted).toBe(true);
  });
});
