// @vitest-environment node
// FeedbackStore and Pin numbering (Req 7.11, 7.12, 14.9, 18.2). Targets are plain objects, so
// these tests need no DOM.
import type { Anchor, FeedbackDTO } from "@pinpoint/shared";
import { describe, expect, it } from "vitest";
import { createFeedbackStore } from "../src/feedback-store";
import type { ApiClient, ApiResult } from "../src/hosts";

type Target = { anchorId: string };

const validAnchor = (id: string): Anchor => ({
  version: 1,
  tagName: "button",
  selector: `#${id}`,
  stableAttributes: { id },
  ariaLabel: null,
  textExcerpt: "Buy",
  relativeX: 0.5,
  relativeY: 0.5,
  viewportWidth: 1280,
  viewportHeight: 800,
});

function feedback(id: string, createdAt: string, anchor: unknown = validAnchor(id)): FeedbackDTO {
  return {
    id,
    projectId: "p",
    pageId: "page",
    canonicalUrl: "https://example.test/",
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
    // Day of the month of `createdAt`, so tests that list by creation order get 1, 2, 3, ...
    pinNumber: Number(createdAt.slice(8, 10)),
    contentVersion: 1,
    editedAt: null,
  };
}

/** Records every request and answers from `pages`, keyed by Canonical_URL. */
function recordingApi(pages: Record<string, ApiResult<FeedbackDTO[]>> = {}) {
  const calls: string[] = [];
  const api: Pick<ApiClient, "listPageFeedback"> = {
    listPageFeedback(url) {
      calls.push(url);
      return Promise.resolve(pages[url] ?? { ok: true, data: [] });
    },
  };
  return { api, calls };
}

/** Resolves every Anchor except those whose stable id is in `missing`. */
const resolveExcept =
  (...missing: string[]) =>
  (anchor: Anchor): Target | null => {
    const id = anchor.stableAttributes.id ?? "";
    return missing.includes(id) ? null : { anchorId: id };
  };

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("stored Pin numbers (Req 13.8)", () => {
  it("shows FeedbackDTO.pinNumber, keeps gaps left by deletions and orders by it", async () => {
    const url = "https://example.test/";
    const { api } = recordingApi({
      [url]: {
        ok: true,
        data: [
          { ...feedback("c", "2026-01-01T00:00:00.000Z"), pinNumber: 9 },
          { ...feedback("a", "2026-01-03T00:00:00.000Z"), pinNumber: 2 },
          { ...feedback("b", "2026-01-02T00:00:00.000Z"), pinNumber: 5 },
        ],
      },
    });
    const store = createFeedbackStore({ api, resolve: resolveExcept("b") });
    store.setPageUrl(url);
    await flush();
    expect(store.items().map((i) => [i.feedback.id, i.pinNumber])).toEqual([
      ["a", 2],
      ["b", 5],
      ["c", 9],
    ]);
    store.add({ ...feedback("d", "2026-01-04T00:00:00.000Z"), pinNumber: 10 });
    expect(store.items().map((i) => i.pinNumber)).toEqual([2, 5, 9, 10]);
    store.destroy();
  });
});
describe("createFeedbackStore", () => {
  it("fetches the Canonical_URL once and resolves stored Anchors", async () => {
    const url = "https://example.test/a";
    const { api, calls } = recordingApi({
      [url]: {
        ok: true,
        data: [
          feedback("f2", "2026-01-02T00:00:00.000Z"),
          feedback("f1", "2026-01-01T00:00:00.000Z"),
        ],
      },
    });
    const store = createFeedbackStore({ api, resolve: resolveExcept() });
    expect(store.setPageUrl("HTTPS://Example.test:443/a?utm_source=x#top")).toBe(true);
    expect(store.loadState.kind).toBe("loading");
    await flush();
    expect(calls).toEqual([url]);
    expect(store.canonicalUrl).toBe(url);
    expect(store.loadState.kind).toBe("loaded");
    expect(store.items().map((i) => [i.feedback.id, i.pinNumber])).toEqual([
      ["f1", 1],
      ["f2", 2],
    ]);
    expect(store.located.get("f1")).toEqual({ anchorId: "f1" });
  });

  it("sends no request and keeps Pins when the Canonical_URL is unchanged (Req 7.12)", async () => {
    const { api, calls } = recordingApi({
      "https://example.test/a": { ok: true, data: [feedback("f1", "2026-01-01T00:00:00.000Z")] },
    });
    const store = createFeedbackStore({ api, resolve: resolveExcept() });
    store.setPageUrl("https://example.test/a");
    await flush();
    const located = store.located;
    expect(store.setPageUrl("https://example.test/a#section")).toBe(false);
    expect(store.setPageUrl("https://example.test/a?fbclid=1")).toBe(false);
    await flush();
    expect(calls).toHaveLength(1);
    expect(store.located).toBe(located);
    expect(store.located.size).toBe(1);
  });

  it("clears previous Pins and fetches the new Page on change (Req 7.11)", async () => {
    const { api, calls } = recordingApi({
      "https://example.test/a": { ok: true, data: [feedback("f1", "2026-01-01T00:00:00.000Z")] },
      "https://example.test/b": { ok: true, data: [feedback("f9", "2026-01-05T00:00:00.000Z")] },
    });
    const store = createFeedbackStore({ api, resolve: resolveExcept() });
    store.setPageUrl("https://example.test/a");
    await flush();
    let changes = 0;
    store.subscribe(() => changes++);
    expect(store.setPageUrl("https://example.test/b")).toBe(true);
    // Cleared synchronously, before the new list arrives.
    expect(store.located.size).toBe(0);
    expect(store.items()).toEqual([]);
    expect(changes).toBe(1);
    await flush();
    expect(calls).toEqual(["https://example.test/a", "https://example.test/b"]);
    expect([...store.located.keys()]).toEqual(["f9"]);
    expect(changes).toBe(2);
  });

  it("ignores invalid URLs", () => {
    const { api, calls } = recordingApi();
    const store = createFeedbackStore({ api, resolve: resolveExcept() });
    expect(store.setPageUrl("not a url")).toBe(false);
    expect(store.setPageUrl("ftp://example.test/")).toBe(false);
    expect(store.canonicalUrl).toBeNull();
    expect(calls).toEqual([]);
  });

  it("keeps Feedback with invalid stored Anchors as unlocated (Req 14.9)", async () => {
    const url = "https://example.test/";
    const { api } = recordingApi({
      [url]: {
        ok: true,
        data: [
          feedback("bad", "2026-01-01T00:00:00.000Z", { version: 2 }),
          feedback("good", "2026-01-02T00:00:00.000Z"),
          feedback("gone", "2026-01-03T00:00:00.000Z"),
          feedback("junk", "2026-01-04T00:00:00.000Z", "not an anchor"),
        ],
      },
    });
    let resolveCalls = 0;
    const resolve = (a: Anchor) => (resolveCalls++, resolveExcept("gone")(a));
    const store = createFeedbackStore({ api, resolve });
    store.setPageUrl(url);
    await flush();
    const items = store.items();
    expect(items.map((i) => [i.feedback.id, i.pinNumber, i.anchor !== null, i.target])).toEqual([
      ["bad", 1, false, null],
      ["good", 2, true, { anchorId: "good" }],
      ["gone", 3, true, null],
      ["junk", 4, false, null],
    ]);
    expect(items[0]!.feedback.title).toBe("Title bad");
    expect([...store.located.keys()]).toEqual(["good"]);
    // Only valid Anchors reach the resolver.
    expect(resolveCalls).toBe(2);
  });

  it("records API errors and thrown rejections", async () => {
    const failing = recordingApi({
      "https://example.test/": { ok: false, kind: "forbidden", message: "no" },
    });
    const store = createFeedbackStore({ api: failing.api, resolve: resolveExcept() });
    store.setPageUrl("https://example.test/");
    await flush();
    expect(store.loadState).toEqual({ kind: "error", error: "forbidden", message: "no" });

    const throwing = createFeedbackStore<Target>({
      api: { listPageFeedback: () => Promise.reject(new Error("offline")) },
      resolve: resolveExcept(),
    });
    throwing.setPageUrl("https://example.test/");
    await flush();
    expect(throwing.loadState).toEqual({ kind: "error", error: "network", message: "offline" });
  });

  it("drops a stale response that arrives after a later Page change", async () => {
    const pending: Record<string, (r: ApiResult<FeedbackDTO[]>) => void> = {};
    const store = createFeedbackStore<Target>({
      api: {
        listPageFeedback: (url) => new Promise((resolve) => (pending[url] = resolve)),
      },
      resolve: resolveExcept(),
    });
    store.setPageUrl("https://example.test/a");
    store.setPageUrl("https://example.test/b");
    pending["https://example.test/b"]!({
      ok: true,
      data: [feedback("b1", "2026-01-01T00:00:00.000Z")],
    });
    await flush();
    pending["https://example.test/a"]!({
      ok: true,
      data: [feedback("a1", "2026-01-01T00:00:00.000Z")],
    });
    await flush();
    expect(store.canonicalUrl).toBe("https://example.test/b");
    expect(store.items().map((i) => i.feedback.id)).toEqual(["b1"]);
  });

  it("destroy clears state, ignores in-flight responses and later calls", async () => {
    const { api, calls } = recordingApi({
      "https://example.test/": { ok: true, data: [feedback("f1", "2026-01-01T00:00:00.000Z")] },
    });
    const store = createFeedbackStore({ api, resolve: resolveExcept() });
    let changes = 0;
    store.subscribe(() => changes++);
    store.setPageUrl("https://example.test/");
    store.destroy();
    store.destroy();
    await flush();
    expect(store.items()).toEqual([]);
    expect(store.located.size).toBe(0);
    expect(changes).toBe(1);
    expect(store.setPageUrl("https://example.test/other")).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it("add resolves a created Feedback, renumbers and notifies; ignores duplicates and other Pages", async () => {
    const url = "https://example.test/";
    const { api } = recordingApi({
      [url]: { ok: true, data: [feedback("f1", "2026-01-01T00:00:00.000Z")] },
    });
    const store = createFeedbackStore({ api, resolve: resolveExcept() });
    store.setPageUrl(url);
    await flush();
    let changes = 0;
    store.subscribe(() => changes++);
    expect(store.add(feedback("f2", "2026-01-02T00:00:00.000Z"))).toBe(true);
    expect(store.items().map((i) => [i.feedback.id, i.pinNumber])).toEqual([
      ["f1", 1],
      ["f2", 2],
    ]);
    expect(store.located.get("f2")).toEqual({ anchorId: "f2" });
    expect(changes).toBe(1);
    expect(store.add(feedback("f2", "2026-01-02T00:00:00.000Z"))).toBe(false);
    expect(store.add({ ...feedback("f3", "2026-01-03T00:00:00.000Z"), canonicalUrl: "x" })).toBe(
      false,
    );
    expect(changes).toBe(1);
  });

  it("reresolve locates retried Feedback and unlocates detached targets, keeping Pin numbers", async () => {
    const url = "https://example.test/";
    const { api } = recordingApi({
      [url]: {
        ok: true,
        data: [
          feedback("f1", "2026-01-01T00:00:00.000Z"),
          feedback("f2", "2026-01-02T00:00:00.000Z"),
          feedback("bad", "2026-01-03T00:00:00.000Z", { broken: true }),
        ],
      },
    });
    const missing = new Set(["f2"]);
    const store = createFeedbackStore<Target>({
      api,
      resolve: (anchor) => {
        const id = anchor.stableAttributes.id ?? "";
        return missing.has(id) ? null : { anchorId: id };
      },
    });
    store.setPageUrl(url);
    await flush();
    let changes = 0;
    store.subscribe(() => changes++);
    const numbers = () => store.items().map((i) => [i.feedback.id, i.pinNumber]);
    const before = numbers();

    // Nothing changed: no notification.
    expect(store.reresolve(() => false)).toBe(false);
    expect(changes).toBe(0);

    // f2's element appears.
    missing.delete("f2");
    expect(store.reresolve(() => false)).toBe(true);
    expect([...store.located.keys()].sort()).toEqual(["f1", "f2"]);
    expect(changes).toBe(1);

    // f1's element is removed and no replacement exists.
    missing.add("f1");
    expect(store.reresolve((t) => t.anchorId === "f1")).toBe(true);
    expect([...store.located.keys()]).toEqual(["f2"]);
    expect(store.items().find((i) => i.feedback.id === "f1")!.target).toBeNull();
    expect(numbers()).toEqual(before);
    expect(changes).toBe(2);
  });
});

describe("reload and update", () => {
  const URL = "https://example.test/";

  it("reload keeps the list on a failed background refresh and retries from the error state", async () => {
    const answers: ApiResult<FeedbackDTO[]>[] = [
      { ok: true, data: [feedback("a", "2026-01-01T00:00:00.000Z")] },
      { ok: false, kind: "server", message: "down" },
      { ok: false, kind: "server", message: "down" },
      { ok: true, data: [feedback("b", "2026-01-01T00:00:00.000Z")] },
    ];
    let notifications = 0;
    const store = createFeedbackStore<Target>({
      api: { listPageFeedback: () => Promise.resolve(answers.shift()!) },
      resolve: resolveExcept(),
    });
    expect(store.reload()).toBe(false);
    store.setPageUrl(URL);
    await flush();
    store.subscribe(() => notifications++);
    expect(store.reload()).toBe(true);
    await flush();
    expect(store.loadState.kind).toBe("loaded");
    expect(store.items().map((i) => i.feedback.id)).toEqual(["a"]);
    expect(notifications).toBe(0);

    // Force the error state through a Page change that fails, then retry.
    store.setPageUrl(`${URL}other`);
    await flush();
    expect(store.loadState.kind).toBe("error");
    expect(store.reload()).toBe(true);
    expect(store.loadState.kind).toBe("loading");
    await flush();
    expect(store.loadState.kind).toBe("loaded");
    store.destroy();
  });

  it("update replaces the Feedback data and keeps the Pin number and target", async () => {
    const { api } = recordingApi({
      [URL]: {
        ok: true,
        data: [
          feedback("a", "2026-01-01T00:00:00.000Z"),
          feedback("b", "2026-01-02T00:00:00.000Z"),
        ],
      },
    });
    const store = createFeedbackStore<Target>({ api, resolve: resolveExcept() });
    store.setPageUrl(URL);
    await flush();
    const before = store.items()[1]!;
    expect(store.update({ ...before.feedback, status: "Resolved" })).toBe(true);
    const after = store.items()[1]!;
    expect(after.feedback.status).toBe("Resolved");
    expect(after.pinNumber).toBe(before.pinNumber);
    expect(after.target).toBe(before.target);
    expect(store.update(feedback("zzz", "2026-01-01T00:00:00.000Z"))).toBe(false);
    store.destroy();
  });
});
