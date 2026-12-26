import { describe, expect, it } from "vitest";
import { createApiClient, NOT_SIGNED_IN_MESSAGE } from "../src/api-client";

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

  it("parses the Role from /me", async () => {
    const { api, calls } = setup(() => json({ role: "Member" }));
    expect(await api.getMyRole()).toEqual({ ok: true, data: "Member" });
    expect(calls[0]?.url).toBe("https://app.example.test/api/projects/p1/me");
  });
});
