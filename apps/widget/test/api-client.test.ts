import { describe, expect, it, vi } from "vitest";
import { createApiClient, NOT_SIGNED_IN_MESSAGE, TIMEOUTS } from "../src/api-client";

type Call = { url: string; init: RequestInit };

function setup(response: () => Response | Promise<Response>, token: string | null = "tok") {
  const calls: Call[] = [];
  let unauthorized = 0;
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return response();
  }) as unknown as typeof fetch;
  const api = createApiClient({
    apiOrigin: "https://app.example.test",
    projectId: "p1",
    fetch: fetchImpl,
    getToken: () => token,
    onUnauthorized: () => unauthorized++,
  });
  return { api, calls, unauthorizedCount: () => unauthorized };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });

const feedback = { id: "f1", title: "Title" };

describe("widget ApiClient", () => {
  it("sends a Bearer token without cookies to the API origin", async () => {
    const { api, calls } = setup(() => json({ items: [feedback] }));
    const result = await api.listPageFeedback("https://site.test/a?b=1");
    expect(result).toEqual({ ok: true, data: [feedback] });
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.url).toBe(
      "https://app.example.test/api/projects/p1/feedback?pageUrl=https%3A%2F%2Fsite.test%2Fa%3Fb%3D1",
    );
    expect(call?.init.credentials).toBe("omit");
    expect(call?.init.signal).toBeInstanceOf(AbortSignal);
    expect((call?.init.headers as Record<string, string>).Authorization).toBe("Bearer tok");
  });

  it("sends no request without a stored token", async () => {
    const { api, calls } = setup(() => json({}), null);
    const result = await api.listPageFeedback("https://site.test/");
    expect(result).toEqual({ ok: false, kind: "unauthorized", message: NOT_SIGNED_IN_MESSAGE });
    expect(calls).toHaveLength(0);
  });

  it.each([
    [400, "validation"],
    [401, "unauthorized"],
    [403, "forbidden"],
    [404, "not_found"],
    [409, "conflict"],
    [429, "rate_limited"],
    [500, "server"],
    [503, "server"],
  ] as const)("maps HTTP %i to %s", async (status, kind) => {
    const { api } = setup(() => json({ error: { code: "x", message: "Nope" } }, status));
    const result = await api.getMyRole();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.kind).toBe(kind);
  });

  it("calls onUnauthorized only for 401", async () => {
    const a = setup(() => json({ error: { code: "unauthorized", message: "x" } }, 401));
    await a.api.getMyRole();
    expect(a.unauthorizedCount()).toBe(1);
    const b = setup(() => json({ error: { code: "forbidden", message: "x" } }, 403));
    await b.api.getMyRole();
    expect(b.unauthorizedCount()).toBe(0);
  });

  it("includes the Retry-After wait in rate limit messages and keeps field names", async () => {
    const limited = setup(() =>
      json({ error: { code: "rate_limited" } }, 429, { "Retry-After": "12" }),
    );
    const r1 = await limited.api.createReply("f1", "hi");
    expect(r1).toMatchObject({
      ok: false,
      kind: "rate_limited",
      message: expect.stringContaining("12 seconds"),
    });
    const invalid = setup(() =>
      json({ error: { code: "validation", message: "Invalid", fields: ["title"] } }, 400),
    );
    const r2 = await invalid.api.createReply("f1", "hi");
    expect(r2).toEqual({ ok: false, kind: "validation", message: "Invalid", fields: ["title"] });
  });

  it("maps fetch rejections to network and aborts to timeout", async () => {
    const network = setup(() => Promise.reject(new TypeError("Failed to fetch")));
    expect(await network.api.getMyRole()).toMatchObject({ ok: false, kind: "network" });
    const timeout = setup(() => Promise.reject(new DOMException("Timed out", "TimeoutError")));
    expect(await timeout.api.getMyRole()).toMatchObject({ ok: false, kind: "timeout" });
  });

  it("sends patchMarkup as a PATCH with the MarkupPatch body", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const { api, calls } = setup(() => json(feedback));
    const patch = {
      anchor: { selector: "#a" },
      area: null,
      expectedMarkupVersion: 3,
    } as unknown as Parameters<NonNullable<typeof api.patchMarkup>>[1];
    expect(await api.patchMarkup?.("f/1", patch)).toEqual({ ok: true, data: feedback });
    expect(calls[0]?.url).toBe("https://app.example.test/api/projects/p1/feedback/f%2F1");
    expect(calls[0]?.init.method).toBe("PATCH");
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual(patch);
    expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal);
    expect(timeout).toHaveBeenCalledExactlyOnceWith(10_000);
    timeout.mockRestore();
  });

  it("maps markup_conflict to conflict with the current Feedback", async () => {
    const current = { id: "f1", title: "Newer" };
    const { api } = setup(() =>
      json({ error: { code: "markup_conflict", message: "x", current } }, 409),
    );
    const patch = { anchor: {}, area: null, expectedMarkupVersion: 1 } as unknown as Parameters<
      NonNullable<typeof api.patchMarkup>
    >[1];
    expect(await api.patchMarkup?.("f1", patch)).toEqual({
      ok: false,
      kind: "conflict",
      message: "Someone else changed this markup.",
      current,
    });
  });

  it("omits current when the markup_conflict body has no valid Feedback", async () => {
    const patch = { anchor: {}, area: null, expectedMarkupVersion: 1 } as unknown as Parameters<
      NonNullable<ReturnType<typeof createApiClient>["patchMarkup"]>
    >[1];
    for (const current of [undefined, { id: 5, title: "Bad" }, "f1"]) {
      const { api } = setup(() => json({ error: { code: "markup_conflict", current } }, 409));
      expect(await api.patchMarkup?.("f1", patch)).toEqual({
        ok: false,
        kind: "conflict",
        message: "Someone else changed this markup.",
      });
    }
  });

  it("times patchMarkup out after 10 seconds", async () => {
    expect(TIMEOUTS.patchMarkup).toBe(10_000);
    // Exercise the setTimeout fallback so fake timers control the abort.
    const original = AbortSignal.timeout;
    Object.defineProperty(AbortSignal, "timeout", { value: undefined, configurable: true });
    vi.useFakeTimers();
    try {
      const hang = (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) =>
          init.signal?.addEventListener("abort", () => reject(init.signal?.reason)),
        );
      const client = createApiClient({
        apiOrigin: "https://app.example.test",
        projectId: "p1",
        fetch: hang as unknown as typeof fetch,
        getToken: () => "tok",
        onUnauthorized: () => {},
      });
      let settled: unknown = "pending";
      const patch = { anchor: {}, area: null, expectedMarkupVersion: 1 } as unknown as Parameters<
        NonNullable<typeof client.patchMarkup>
      >[1];
      void client.patchMarkup?.("f1", patch).then((r) => (settled = r));
      await vi.advanceTimersByTimeAsync(9_999);
      expect(settled).toBe("pending");
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toMatchObject({ ok: false, kind: "timeout" });
    } finally {
      vi.useRealTimers();
      Object.defineProperty(AbortSignal, "timeout", { value: original, configurable: true });
    }
  });

  it("keeps the project_archived message", async () => {
    const { api } = setup(() =>
      json({ error: { code: "project_archived", message: "This project is archived." } }, 409),
    );
    expect(await api.setStatus("f1", "Resolved")).toEqual({
      ok: false,
      kind: "conflict",
      message: "This project is archived.",
    });
  });

  it("parses the Role and User ID from /me", async () => {
    const { api, calls } = setup(() => json({ role: "Member", userId: "u1" }));
    expect(await api.getMyRole()).toEqual({ ok: true, data: { role: "Member", userId: "u1" } });
    expect(calls[0]?.url).toBe("https://app.example.test/api/projects/p1/me");
  });

  it("rejects a /me response without a User ID", async () => {
    const { api } = setup(() => json({ role: "Member" }));
    expect(await api.getMyRole()).toMatchObject({ ok: false, kind: "server" });
  });

  const reply = { id: "r1", body: "Hi" };
  const revision = { version: 1, body: "Body", editorName: "Ann", savedAt: "2026-01-01T00:00:00Z" };
  const edit = { title: "T", body: "B", category: "Bug", expectedVersion: 2 } as const;
  const noContent = () => new Response(null, { status: 204 });

  it.each([
    [
      "setPriority",
      (api: ReturnType<typeof setup>["api"]) => api.setPriority("f1", "High"),
      () => json(feedback),
      "PATCH",
      "/feedback/f1",
      { priority: "High" },
      feedback,
    ],
    [
      "editFeedback",
      (api: ReturnType<typeof setup>["api"]) => api.editFeedback("f1", edit),
      () => json(feedback),
      "PATCH",
      "/feedback/f1",
      edit,
      feedback,
    ],
    [
      "deleteFeedback",
      (api: ReturnType<typeof setup>["api"]) => api.deleteFeedback("f1"),
      noContent,
      "DELETE",
      "/feedback/f1",
      undefined,
      undefined,
    ],
    [
      "editReply",
      (api: ReturnType<typeof setup>["api"]) =>
        api.editReply("f1", "r1", { body: "Hi", expectedVersion: 1 }),
      () => json(reply),
      "PATCH",
      "/feedback/f1/replies/r1",
      { body: "Hi", expectedVersion: 1 },
      reply,
    ],
    [
      "deleteReply",
      (api: ReturnType<typeof setup>["api"]) => api.deleteReply("f1", "r1"),
      noContent,
      "DELETE",
      "/feedback/f1/replies/r1",
      undefined,
      undefined,
    ],
    [
      "getFeedbackHistory",
      (api: ReturnType<typeof setup>["api"]) => api.getFeedbackHistory("f1"),
      () => json({ items: [revision] }),
      "GET",
      "/feedback/f1/history",
      undefined,
      [revision],
    ],
    [
      "getReplyHistory",
      (api: ReturnType<typeof setup>["api"]) => api.getReplyHistory("f1", "r1"),
      () => json({ items: [revision] }),
      "GET",
      "/feedback/f1/replies/r1/history",
      undefined,
      [revision],
    ],
  ] as const)(
    "%s sends %s with the Bearer token",
    async (_name, call, response, method, path, body, data) => {
      const { api, calls } = setup(response);
      expect(await call(api)).toEqual({ ok: true, data });
      expect(calls).toHaveLength(1);
      const [c] = calls;
      expect(c?.url).toBe(`https://app.example.test/api/projects/p1${path}`);
      expect(c?.init.method).toBe(method);
      expect(c?.init.credentials).toBe("omit");
      expect((c?.init.headers as Record<string, string>).Authorization).toBe("Bearer tok");
      expect(c?.init.body === undefined ? undefined : JSON.parse(String(c.init.body))).toEqual(
        body,
      );
    },
  );

  it("sends no edit, delete or history request without a stored token", async () => {
    const { api, calls } = setup(noContent, null);
    for (const result of [
      await api.editFeedback("f1", edit),
      await api.deleteFeedback("f1"),
      await api.deleteReply("f1", "r1"),
      await api.getReplyHistory("f1", "r1"),
    ]) {
      expect(result).toEqual({ ok: false, kind: "unauthorized", message: NOT_SIGNED_IN_MESSAGE });
    }
    expect(calls).toHaveLength(0);
  });

  it("returns a version_conflict result carrying the current item on a stale edit", async () => {
    const current = { ...feedback, title: "Newer" };
    const { api } = setup(() =>
      json({ error: { code: "version_conflict", message: "Changed elsewhere" }, current }, 409),
    );
    expect(await api.editFeedback("f1", edit)).toEqual({
      ok: false,
      kind: "version_conflict",
      message: "Changed elsewhere",
      current,
    });
    const replies = setup(() =>
      json({ error: { code: "version_conflict", message: "x" }, current: reply }, 409),
    );
    expect(await replies.api.editReply("f1", "r1", { body: "Hi", expectedVersion: 1 })).toEqual({
      ok: false,
      kind: "version_conflict",
      message: "x",
      current: reply,
    });
  });

  it("keeps other 409s, such as an archived Project, as a plain conflict", async () => {
    const { api } = setup(() =>
      json({ error: { code: "project_archived", message: "Archived" } }, 409),
    );
    expect(await api.editFeedback("f1", edit)).toEqual({
      ok: false,
      kind: "conflict",
      message: "Archived",
    });
    const malformed = setup(() =>
      json({ error: { code: "version_conflict", message: "x" }, current: { nope: 1 } }, 409),
    );
    expect(await malformed.api.editFeedback("f1", edit)).toMatchObject({ kind: "conflict" });
  });

  it("maps a 404 on delete to not_found", async () => {
    const { api } = setup(() => json({ error: { code: "not_found", message: "Not found" } }, 404));
    expect(await api.deleteFeedback("f1")).toMatchObject({ ok: false, kind: "not_found" });
  });
});
