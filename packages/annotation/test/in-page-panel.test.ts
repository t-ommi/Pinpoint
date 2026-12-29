// In_Page_Panel through initAnnotation (Req 19.1, 19.5 to 19.8, 25.4, 25.9, 27.4 to 27.6, 28.1,
// 28.2, 29.1 to 29.3, 29.8). The UiRoot's shadow root is closed, so the test captures it when
// initAnnotation attaches it.
import {
  CATEGORIES,
  PRIORITIES,
  SELECTABLE_PRIORITIES,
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
  CONFIRM_CLASS,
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

function reply(
  id: string,
  body: string,
  createdAt: string,
  overrides: Partial<ReplyDTO> = {},
): ReplyDTO {
  return {
    id,
    feedbackId: "a",
    authorId: "u2",
    authorName: "Bo",
    body,
    contentVersion: 1,
    editedAt: null,
    createdAt,
    ...overrides,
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
  userId?: string;
  items?: FeedbackDTO[];
  replies?: ReplyDTO[];
  list?: () => Promise<ApiResult<FeedbackDTO[]>>;
  thread?: (id: string) => Promise<ApiResult<ThreadDTO>>;
}

let shadow: ShadowRoot;
let handle: AnnotationHandle | null = null;
let api: ApiClient & { [K in keyof ApiClient]: ReturnType<typeof vi.fn> };

function setup(options: Setup = {}) {
  const items = options.items ?? [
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
              replies: options.replies ?? [
                reply("r2", "Second", "2026-01-03T10:00:00.000Z"),
                reply("r1", "<img src=x onerror=alert(1)>", "2026-01-02T10:00:00.000Z"),
              ],
            },
          })),
    ),
    createReply: vi.fn(),
    setStatus: vi.fn(),
    setPriority: vi.fn(),
    editFeedback: vi.fn(),
    deleteFeedback: vi.fn(),
    editReply: vi.fn(),
    deleteReply: vi.fn(),
    getFeedbackHistory: vi.fn(),
    getReplyHistory: vi.fn(),
    getMyRole: vi.fn(() =>
      Promise.resolve({
        ok: true,
        data: { role: options.role ?? "Member", userId: options.userId ?? "u-test" },
      }),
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

// --- Priority, edit, delete and history controls (Req 6, 7, 9 to 14, 16) ------------------------

const ME = "me";
const ROLES: Role[] = ["Owner", "Member", "Reviewer"];
// Scoped to the Edit_Confirmation and Delete_Confirmation dialogs: initAnnotation also mounts the
// annotation-tools ConflictDialog, which is an alertdialog too.
const CONFIRM_DIALOG = `.${CONFIRM_CLASS}[role="alertdialog"]`;
const confirmButton = () => q<HTMLButtonElement>(`${CONFIRM_DIALOG} [data-role="confirm"]`);
const cancelDialogButton = () => q<HTMLButtonElement>(`${CONFIRM_DIALOG} [data-role="cancel"]`);
const dialog = () => q(CONFIRM_DIALOG);
const submit = (form: HTMLFormElement) =>
  form.dispatchEvent(new Event("submit", { cancelable: true }));
const has = (sel: string) => q(sel) !== null;

/** Opens the thread of Feedback "a" (edited, with one edited Reply "r1") as `role`. */
async function openEditedThread(role: Role, feedbackAuthor: boolean, replyAuthor = feedbackAuthor) {
  const result = setup({
    role,
    userId: ME,
    items: [
      feedback("a", {
        authorId: feedbackAuthor ? ME : "other",
        contentVersion: 2,
        editedAt: "2026-01-05T10:00:00.000Z",
      }),
    ],
    replies: [
      reply("r1", "Reply text", "2026-01-02T10:00:00.000Z", {
        authorId: replyAuthor ? ME : "other",
        contentVersion: 2,
        editedAt: "2026-01-06T10:00:00.000Z",
      }),
    ],
  });
  await openPanel();
  itemButtons()[0]!.click();
  await flush();
  return result;
}

describe("permission matrix (Req 6.5, 9.1, 10.1, 12.7, 12.8, 13.1, 14.1, 16.4, 16.6)", () => {
  // The reference table of Req 16.1, written out independently of canOnItem.
  const expected = (role: Role, author: boolean) => ({
    priority: role !== "Reviewer" || author,
    edit: author,
    delete: author || role === "Owner",
    history: author || role === "Owner",
  });

  for (const role of ROLES) {
    for (const author of [true, false]) {
      it(`${role}, ${author ? "author" : "not the author"}: Feedback controls`, async () => {
        await openEditedThread(role, author);
        const want = expected(role, author);
        expect(has('[data-edit-for="a"]')).toBe(want.edit);
        expect(has('[data-delete-for="a"]')).toBe(want.delete);
        expect(buttonByText(PANEL_TEXT.viewHistory) !== undefined).toBe(want.history);
        // A Priority control, or the read-only text (Req 6.5).
        expect(has("#pp-panel-priority")).toBe(want.priority);
        if (!want.priority) expect(text()).toContain(`${PANEL_TEXT.priorityLabel}: None`);
      });

      it(`${role}, ${author ? "author" : "not the author"}: Reply controls`, async () => {
        await openEditedThread(role, false, author);
        const want = expected(role, author);
        const item = q('[data-reply-id="r1"]')!;
        expect(item.querySelector('[data-edit-for="r1"]') !== null).toBe(want.edit);
        expect(item.querySelector('[data-delete-for="r1"]') !== null).toBe(want.delete);
        expect(item.querySelector('button[aria-label^="View history"]') !== null).toBe(
          want.history,
        );
      });
    }
  }

  it("shows no edit, delete or history control before the Role is known", async () => {
    const pending = deferred<ApiResult<{ role: Role; userId: string }>>();
    setup({ items: [feedback("a", { authorId: ME, contentVersion: 2 })] });
    api.getMyRole.mockReturnValue(pending.promise);
    await openPanel();
    itemButtons()[0]!.click();
    await flush();
    expect(has("[data-edit-for]")).toBe(false);
    expect(has("[data-delete-for]")).toBe(false);
    expect(has("#pp-panel-priority")).toBe(false);
  });

  it("shows no history control for items that were never edited", async () => {
    setup({
      role: "Owner",
      userId: ME,
      items: [feedback("a", { authorId: ME })],
      replies: [reply("r1", "Plain", "2026-01-02T10:00:00.000Z", { authorId: ME })],
    });
    await openPanel();
    itemButtons()[0]!.click();
    await flush();
    expect(buttonByText(PANEL_TEXT.viewHistory)).toBeUndefined();
    expect(has("[data-edited-marker]")).toBe(false);
  });
});

describe("Priority and Edited_Marker display (Req 6.8, 7.4, 11.1, 11.3, 11.4)", () => {
  it("shows the Priority badge and Edited_Marker in the list and filters by Priority", async () => {
    setup({
      items: [
        feedback("a", {
          priority: "Urgent",
          contentVersion: 2,
          editedAt: "2026-01-05T10:00:00.000Z",
        }),
        feedback("b", { priority: "Low", createdAt: "2026-01-02T10:00:00.000Z" }),
      ],
    });
    await openPanel();
    const [first, second] = itemButtons();
    expect(first!.querySelector('[data-priority="Urgent"]')?.textContent).toContain("Urgent");
    expect(first!.querySelector("[data-edited-marker]")).not.toBeNull();
    expect(second!.querySelector('[data-priority="Low"]')).not.toBeNull();
    expect(second!.querySelector("[data-edited-marker]")).toBeNull();

    const filter = q<HTMLSelectElement>("#pp-panel-filter-priority")!;
    expect([...filter.options].slice(1).map((o) => o.value)).toEqual([...PRIORITIES]);
    filter.value = "Low";
    filter.dispatchEvent(new Event("change"));
    expect(itemButtons().map((b) => b.dataset.feedbackId)).toEqual(["b"]);
  });

  it("gives the thread's Edited_Marker a tooltip and accessible description (Req 11.2)", async () => {
    await openEditedThread("Member", true);
    const marker = q('[data-edited-marker][tabindex="0"]')!;
    const tip = q(`#${marker.getAttribute("aria-describedby")}`)!;
    expect(tip.getAttribute("role")).toBe("tooltip");
    expect(tip.textContent).toMatch(/^Edited /);
  });

  it("lets a Member set the Priority and restores the saved value on failure (Req 6.5, 6.6)", async () => {
    setup({ role: "Member" });
    await openPanel();
    itemButtons()[0]!.click();
    await flush();
    const select = q<HTMLSelectElement>("#pp-panel-priority")!;
    expect([...select.options].map((o) => o.value)).toEqual(["None", ...SELECTABLE_PRIORITIES]);
    api.setPriority.mockResolvedValueOnce(fail());
    select.value = "High";
    select.dispatchEvent(new Event("change"));
    await flush();
    expect(select.value).toBe("None");
    expect(text()).toContain(PANEL_TEXT.priorityFailed);
    api.setPriority.mockResolvedValueOnce({ ok: true, data: feedback("a", { priority: "High" }) });
    select.value = "High";
    select.dispatchEvent(new Event("change"));
    await flush();
    expect(api.setPriority).toHaveBeenLastCalledWith("a", "High");
    expect(select.value).toBe("High");
  });
});

describe("editing Feedback (Req 9.2 to 9.6, 9.12 to 9.15, 16.6)", () => {
  const form = () => q<HTMLFormElement>('[data-edit-form="feedback"]')!;
  const field = () => form().querySelector("textarea")!;

  it("prefills the form, confirms in the UiRoot, then sends the split text and version", async () => {
    await openEditedThread("Member", true);
    const saved = feedback("a", {
      authorId: ME,
      title: "New title",
      body: "New body",
      category: "Design",
      contentVersion: 3,
      editedAt: "2026-01-07T10:00:00.000Z",
    });
    api.editFeedback.mockResolvedValue({ ok: true, data: saved });
    api.getThread.mockResolvedValue({ ok: true, data: { feedback: saved, replies: [] } });
    q<HTMLButtonElement>('[data-edit-for="a"]')!.click();
    expect(field().value).toBe("Title a\n\nBody a");
    expect(form().querySelector("select")!.value).toBe("Bug");
    expect(shadow.activeElement).toBe(field());

    field().value = "New title\n\nNew body";
    form().querySelector("select")!.value = "Design";
    submit(form());
    expect(dialog()).not.toBeNull();
    expect(dialog()!.textContent).toContain(PANEL_TEXT.editConfirmMessage);
    expect(api.editFeedback).not.toHaveBeenCalled();

    confirmButton()!.click();
    await flush();
    expect(api.editFeedback).toHaveBeenCalledWith("a", {
      title: "New title",
      body: "New body",
      category: "Design",
      expectedVersion: 2,
    });
    expect(dialog()).toBeNull();
    expect(q('[data-edit-form="feedback"]')).toBeNull();
    expect(text()).toContain("New body");
    expect(has("[data-edited-marker]")).toBe(true);
  });

  it("sends nothing on cancel or Escape, keeps the form and focuses save (Req 9.6)", async () => {
    await openEditedThread("Member", true);
    q<HTMLButtonElement>('[data-edit-for="a"]')!.click();
    field().value = "Changed";
    submit(form());
    cancelDialogButton()!.click();
    await flush();
    expect(dialog()).toBeNull();
    expect(field().value).toBe("Changed");
    expect(shadow.activeElement).toBe(form().querySelector('button[type="submit"]'));

    submit(form());
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await flush();
    expect(dialog()).toBeNull();
    expect(api.editFeedback).not.toHaveBeenCalled();
    expect(field().value).toBe("Changed");
  });

  it("opens no dialog and sends nothing when the text is invalid (Req 9.4)", async () => {
    await openEditedThread("Member", true);
    q<HTMLButtonElement>('[data-edit-for="a"]')!.click();
    field().value = "   ";
    submit(form());
    expect(dialog()).toBeNull();
    expect(api.editFeedback).not.toHaveBeenCalled();
    expect(form().textContent).toContain(PANEL_TEXT.editInvalid);
    expect(field().getAttribute("aria-invalid")).toBe("true");
  });

  it("closes the form on cancel and returns focus to the edit control (Req 9.15)", async () => {
    await openEditedThread("Member", true);
    q<HTMLButtonElement>('[data-edit-for="a"]')!.click();
    buttonByText(PANEL_TEXT.cancel)!.click();
    expect(q('[data-edit-form="feedback"]')).toBeNull();
    expect(shadow.activeElement).toBe(q('[data-edit-for="a"]'));
  });

  it("keeps the entered text and shows the latest content on a version conflict (Req 9.12)", async () => {
    await openEditedThread("Member", true);
    api.editFeedback.mockResolvedValue({
      ok: false,
      kind: "version_conflict",
      message: "stale",
      current: feedback("a", {
        authorId: ME,
        title: "Server title",
        body: "Server body",
        contentVersion: 3,
      }),
    });
    q<HTMLButtonElement>('[data-edit-for="a"]')!.click();
    field().value = "Mine";
    submit(form());
    confirmButton()!.click();
    await flush();
    expect(dialog()).toBeNull();
    expect(field().value).toBe("Mine");
    expect(form().textContent).toContain(PANEL_TEXT.editConflict);
    expect(form().querySelector("[data-edit-latest]")!.textContent).toContain("Server body");
  });

  it("keeps the form and says the change was not saved on another failure (Req 9.13)", async () => {
    await openEditedThread("Member", true);
    api.editFeedback.mockResolvedValue(fail("network"));
    q<HTMLButtonElement>('[data-edit-for="a"]')!.click();
    field().value = "Mine";
    submit(form());
    confirmButton()!.click();
    await flush();
    expect(dialog()).toBeNull();
    expect(field().value).toBe("Mine");
    expect(form().textContent).toContain(PANEL_TEXT.editFailed);
  });
});

describe("editing Replies (Req 10.2 to 10.4, 10.11, 10.12)", () => {
  it("confirms, then sends the body and the Reply version", async () => {
    await openEditedThread("Reviewer", false, true);
    const saved = reply("r1", "Fixed", "2026-01-02T10:00:00.000Z", {
      authorId: ME,
      contentVersion: 3,
      editedAt: "2026-01-07T10:00:00.000Z",
    });
    api.editReply.mockResolvedValue({ ok: true, data: saved });
    api.getThread.mockResolvedValue({
      ok: true,
      data: { feedback: feedback("a", { contentVersion: 2 }), replies: [saved] },
    });
    q<HTMLButtonElement>('[data-edit-for="r1"]')!.click();
    const form = q<HTMLFormElement>('[data-edit-form="reply"]')!;
    const input = form.querySelector("textarea")!;
    expect(input.value).toBe("Reply text");
    expect(form.querySelector("select")).toBeNull();
    input.value = "  Fixed  ";
    submit(form);
    expect(api.editReply).not.toHaveBeenCalled();
    confirmButton()!.click();
    await flush();
    expect(api.editReply).toHaveBeenCalledWith("a", "r1", { body: "Fixed", expectedVersion: 2 });
    expect(q('[data-reply-id="r1"]')!.textContent).toContain("Fixed");
  });

  it("closes without a request on cancel and returns focus to the edit control", async () => {
    await openEditedThread("Reviewer", false, true);
    q<HTMLButtonElement>('[data-edit-for="r1"]')!.click();
    buttonByText(PANEL_TEXT.cancel)!.click();
    expect(q('[data-edit-form="reply"]')).toBeNull();
    expect(api.editReply).not.toHaveBeenCalled();
    expect(shadow.activeElement).toBe(q('[data-edit-for="r1"]'));
  });
});

describe("deleting (Req 13.2, 13.9, 13.10, 13.12, 13.13, 14.2, 14.7, 14.8, 16.6)", () => {
  it("deletes Feedback after confirmation, closes the thread and refreshes the list", async () => {
    await openEditedThread("Owner", false);
    api.deleteFeedback.mockResolvedValue({ ok: true, data: undefined });
    const control = q<HTMLButtonElement>('[data-delete-for="a"]')!;
    control.click();
    expect(dialog()!.textContent).toContain("Title a");
    expect(api.deleteFeedback).not.toHaveBeenCalled();
    const lists = api.listPageFeedback.mock.calls.length;
    confirmButton()!.click();
    // A second click while the request is pending sends nothing more.
    expect(confirmButton()!.disabled).toBe(true);
    await flush();
    expect(api.deleteFeedback).toHaveBeenCalledTimes(1);
    expect(api.deleteFeedback).toHaveBeenCalledWith("a");
    expect(dialog()).toBeNull();
    expect(itemButtons()).toHaveLength(0);
    expect(api.listPageFeedback.mock.calls.length).toBe(lists + 1);
  });

  it("sends nothing on cancel and returns focus to the delete control (Req 13.12)", async () => {
    await openEditedThread("Owner", false);
    const control = q<HTMLButtonElement>('[data-delete-for="a"]')!;
    control.click();
    cancelDialogButton()!.click();
    await flush();
    expect(api.deleteFeedback).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();
    expect(shadow.activeElement).toBe(control);
  });

  it("keeps the Feedback and shows an error when deletion fails (Req 13.10)", async () => {
    await openEditedThread("Owner", false);
    api.deleteFeedback.mockResolvedValue(fail());
    q<HTMLButtonElement>('[data-delete-for="a"]')!.click();
    confirmButton()!.click();
    await flush();
    expect(dialog()).toBeNull();
    expect(text()).toContain(PANEL_TEXT.feedbackDeleteFailed);
    expect(q("#pp-panel-thread-title")).not.toBeNull();
  });

  it("deletes a Reply after confirmation and removes it from the thread (Req 14.2, 14.7)", async () => {
    await openEditedThread("Owner", false);
    api.deleteReply.mockResolvedValue({ ok: true, data: undefined });
    q<HTMLButtonElement>('[data-reply-id="r1"] [data-delete-for="r1"]')!.click();
    expect(dialog()!.textContent).toContain("Reply text");
    expect(api.deleteReply).not.toHaveBeenCalled();
    confirmButton()!.click();
    await flush();
    expect(api.deleteReply).toHaveBeenCalledWith("a", "r1");
    expect(dialog()).toBeNull();
  });

  it("keeps the Reply and shows an error when deletion fails (Req 14.8)", async () => {
    await openEditedThread("Owner", false);
    api.deleteReply.mockResolvedValue(fail());
    q<HTMLButtonElement>('[data-reply-id="r1"] [data-delete-for="r1"]')!.click();
    confirmButton()!.click();
    await flush();
    expect(text()).toContain(PANEL_TEXT.replyDeleteFailed);
    expect(qa("[data-reply-id]")).toHaveLength(1);
  });
});

describe("history dialog (Req 12.9)", () => {
  it("lists Revisions newest first with Current and Original labels as plain text", async () => {
    await openEditedThread("Owner", false);
    api.getFeedbackHistory.mockResolvedValue({
      ok: true,
      data: [
        {
          version: 1,
          title: "Old",
          body: "<b>old</b>",
          category: "Bug",
          editorName: "Ada",
          savedAt: "2026-01-01T10:00:00.000Z",
        },
        {
          version: 2,
          title: "New",
          body: "new",
          category: "Design",
          editorName: "Ada",
          savedAt: "2026-01-05T10:00:00.000Z",
        },
      ],
    });
    const opener = buttonByText(PANEL_TEXT.viewHistory)!;
    opener.click();
    await flush();
    const entries = qa('[role="dialog"][aria-labelledby^="pp-history"] li');
    expect(entries.map((e) => e.dataset.version)).toEqual(["2", "1"]);
    expect(entries[0]!.textContent).toContain(PANEL_TEXT.current);
    expect(entries[1]!.textContent).toContain(PANEL_TEXT.original);
    expect(entries[1]!.textContent).toContain("<b>old</b>");
    expect(entries[1]!.querySelector("b")).toBeNull();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(q('[role="dialog"][aria-labelledby^="pp-history"]')).toBeNull();
    expect(shadow.activeElement).toBe(opener);
  });

  it("loads a Reply's history from the Reply endpoint", async () => {
    await openEditedThread("Owner", false);
    api.getReplyHistory.mockResolvedValue({
      ok: true,
      data: [{ version: 1, body: "first", editorName: "Bo", savedAt: "2026-01-02T10:00:00.000Z" }],
    });
    q<HTMLButtonElement>('[data-reply-id="r1"] button[aria-label^="View history"]')!.click();
    await flush();
    expect(api.getReplyHistory).toHaveBeenCalledWith("a", "r1");
    expect(q('[role="dialog"][aria-labelledby^="pp-history"]')!.textContent).toContain("first");
  });
});
