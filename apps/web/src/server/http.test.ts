// Unit tests for the route pipeline in http.ts (Req 6.5, 8.3, 8.4, 9.3, 9.8, 31.2, 31.3).
// External reads (Project origins, Memberships, Session) come from in-memory tables passed as
// `RouteDeps`, so the order of checks is tested without a database.
import { ProjectParams, UuidSchema } from "@pinpoint/shared";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { Forbidden } from "./errors";
import type { MembershipRow } from "./guard";
import {
  INTERNAL_ERROR_BODY,
  MAX_BODY_BYTES,
  definePreflight,
  defineRoute,
  describeErrorForLog,
  json,
  notFound,
  readBodyCapped,
  routeLabel,
  selectCredential,
  sessionAllowed,
  toErrorResponse,
} from "./http";
import type { RouteDeps } from "./http";
import { issueReviewToken } from "./review-token";

const secret = "http-test-secret";
const appUrl = "https://app.example.test";
const userId = "11111111-1111-4111-8111-111111111111";
const projectId = "22222222-2222-4222-8222-222222222222";
const otherProject = "33333333-3333-4333-8333-333333333333";
const siteOrigin = "https://site.example.test";
const now = new Date("2026-01-01T00:00:00Z");

type Calls = { origins: number; memberships: number; handler: number };

function makeDeps(
  role: MembershipRow["role"] | null = "REVIEWER",
  calls: Calls = { origins: 0, memberships: 0, handler: 0 },
): Partial<RouteDeps> {
  return {
    now: () => now,
    appUrl: () => appUrl,
    reviewTokenSecret: () => secret,
    readProjectOrigins: async (pid) => {
      calls.origins += 1;
      return pid === projectId ? { baseUrl: `${siteOrigin}/`, allowedOrigins: [siteOrigin] } : null;
    },
    readMembership: async (pid, uid) => {
      calls.memberships += 1;
      return role !== null && pid === projectId && uid === userId
        ? { role, project: { id: projectId, archivedAt: null } }
        : null;
    },
    sessionUserId: async () => null,
    logError: () => undefined,
  };
}

const ctx = (pid: string = projectId) => ({ params: Promise.resolve({ projectId: pid }) });

async function bearer(pid: string = projectId): Promise<string> {
  return `Bearer ${(await issueReviewToken(userId, pid, now, { secret })).token}`;
}

function widgetRoute(deps: Partial<RouteDeps>, calls?: Calls) {
  return defineRoute(
    {
      widget: true,
      op: "feedback.create",
      params: ProjectParams,
      body: z.strictObject({ title: z.string().min(1), count: z.number().optional() }),
      handler: ({ body, member, principal }) => {
        if (calls) calls.handler += 1;
        return json({ title: body.title, role: member.role, via: principal.via }, { status: 201 });
      },
    },
    deps,
  );
}

function post(body: string, headers: Record<string, string> = {}, pid = projectId): Request {
  return new Request(`${appUrl}/api/projects/${pid}/feedback`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });
}

async function errorOf(res: Response) {
  return (await res.json()) as { error: { code: string; message: string; fields?: string[] } };
}

describe("toErrorResponse and notFound", () => {
  it("returns the fixed Not_Found_Response body", async () => {
    const res = notFound();
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: { code: "not_found", message: "Not found" } });
  });

  it("hides the details of unknown errors", async () => {
    const res = toErrorResponse(new Error("SELECT password_hash FROM users; secret=abc"));
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      error: { code: "internal", message: "Something went wrong." },
    });
    expect(text).not.toContain("secret");
  });

  it("keeps the code and status of typed errors", async () => {
    const res = toErrorResponse(new Forbidden());
    expect(res.status).toBe(403);
    expect((await errorOf(res)).error.code).toBe("forbidden");
  });
});

describe("readBodyCapped", () => {
  it("reads a body up to the limit and rejects one byte more", async () => {
    const ok = new Request(appUrl, { method: "POST", body: "a".repeat(MAX_BODY_BYTES) });
    expect((await readBodyCapped(ok)).byteLength).toBe(MAX_BODY_BYTES);
    const big = new Request(appUrl, { method: "POST", body: "a".repeat(MAX_BODY_BYTES + 1) });
    await expect(readBodyCapped(big)).rejects.toMatchObject({ status: 413 });
  });

  it("counts streamed bytes when Content-Length is absent", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < 3; i += 1) controller.enqueue(new Uint8Array(30_000));
        controller.close();
      },
    });
    const req = new Request(appUrl, {
      method: "POST",
      body: stream,
      duplex: "half",
    } as RequestInit);
    expect(req.headers.get("content-length")).toBeNull();
    await expect(readBodyCapped(req)).rejects.toMatchObject({ status: 413 });
  });

  it.each(["10", "abc", "-1"])(
    "counts streamed bytes when Content-Length is %s and the body is larger",
    async (declared) => {
      const req = new Request(appUrl, {
        method: "POST",
        headers: { "content-length": declared },
        body: chunked(MAX_BODY_BYTES + 1),
        duplex: "half",
      } as RequestInit);
      await expect(readBodyCapped(req)).rejects.toMatchObject({ status: 413 });
    },
  );

  it("rejects a declared Content-Length over the limit without reading the body", async () => {
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.close();
      },
    });
    const req = new Request(appUrl, {
      method: "POST",
      headers: { "content-length": String(MAX_BODY_BYTES + 1) },
      body,
      duplex: "half",
    } as RequestInit);
    await expect(readBodyCapped(req)).rejects.toMatchObject({ status: 413 });
    expect(pulled).toBeLessThanOrEqual(1); // Only the stream's own start-up pull, never a read.
  });
});

/** A chunked body of `total` bytes in 1,000-byte chunks, without Content-Length. */
function chunked(total: number): ReadableStream<Uint8Array> {
  let sent = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= total) {
        controller.close();
        return;
      }
      const size = Math.min(1_000, total - sent);
      sent += size;
      controller.enqueue(new Uint8Array(size));
    },
  });
}

describe("server error logs", () => {
  it("labels the route without the query string or an Invite token", () => {
    const req = (path: string, method = "GET") => new Request(`${appUrl}${path}`, { method });
    expect(routeLabel(req("/api/projects?archived=true"))).toBe("GET /api/projects");
    expect(routeLabel(req("/api/invites/s3cr3t-token/accept", "POST"))).toBe(
      "POST /api/invites/[token]/accept",
    );
    expect(routeLabel(req("/api/invites/s3cr3t-token"))).toBe("GET /api/invites/[token]");
  });

  it("keeps the name, message, stack and code and drops other error properties", () => {
    const err = Object.assign(new Error("Unique constraint failed"), {
      code: "P2002",
      meta: { target: ["email"], value: "secret-meta" },
    });
    const entry = describeErrorForLog(err);
    expect(entry).toMatchObject({ name: "Error", message: "Unique constraint failed" });
    expect(entry.code).toBe("P2002");
    expect(entry.stack).toContain("Unique constraint failed");
    expect(JSON.stringify(entry)).not.toContain("secret-meta");
    expect(describeErrorForLog("raw string thrown")).toEqual({
      name: "NonError",
      message: "string",
    });
  });

  it("omits the query arguments of a Prisma validation error", () => {
    const err = new Error("Invalid `prisma.user.create()` invocation: { password: 'hunter2' }");
    err.name = "PrismaClientValidationError";
    err.stack = `${err.name}: ${err.message}\n    at create (db.ts:1:1)`;
    const text = JSON.stringify(describeErrorForLog(err));
    expect(text).not.toContain("hunter2");
    expect(text).toContain("at create");
  });

  it("logs the request ID, route and error of a crash, never the body or credentials", async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      lines.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
    });
    try {
      const deps = makeDeps();
      delete deps.logError; // The default logger is under test.
      const route = defineRoute(
        {
          widget: true,
          op: "feedback.create",
          params: ProjectParams,
          body: z.strictObject({ title: z.string() }),
          handler: () => {
            throw new Error("database connection lost");
          },
        },
        deps,
      );
      const token = await bearer();
      const res = await route(
        post(JSON.stringify({ title: "body-secret-title" }), {
          authorization: token,
          cookie: "authjs.session-token=cookie-secret",
        }),
        ctx(),
      );
      expect(res.status).toBe(500);
      const requestId = res.headers.get("x-request-id") as string;
      const logged = lines.join("\n");
      expect(logged).toContain(requestId);
      expect(logged).toContain(`POST /api/projects/${projectId}/feedback`);
      expect(logged).toContain("database connection lost");
      expect(logged).toContain('"name":"Error"');
      for (const secretValue of ["body-secret-title", "cookie-secret", token.slice(7)]) {
        expect(logged).not.toContain(secretValue);
      }
    } finally {
      spy.mockRestore();
    }
  });
});

describe("sessionAllowed", () => {
  it("allows Sessions only without Origin or from the app origin", () => {
    expect(sessionAllowed(null, appUrl)).toBe(true);
    expect(sessionAllowed("https://APP.example.test:443", appUrl)).toBe(true);
    expect(sessionAllowed(siteOrigin, appUrl)).toBe(false);
  });
});

describe("selectCredential", () => {
  const base = { widget: true, pathProjectId: projectId, appUrl };

  it("uses Bearer only on Widget routes with a path Project", () => {
    expect(selectCredential({ ...base, authorization: "Bearer x", origin: siteOrigin })).toBe(
      "bearer",
    );
    expect(selectCredential({ ...base, authorization: "Bearer x", origin: appUrl })).toBe("bearer");
    expect(selectCredential({ ...base, authorization: "Bearer x", origin: null })).toBe("bearer");
    expect(
      selectCredential({ ...base, widget: false, authorization: "Bearer x", origin: appUrl }),
    ).toBe("session");
  });

  it("uses the Session only without Origin or from the app origin", () => {
    expect(selectCredential({ ...base, authorization: null, origin: null })).toBe("session");
    expect(selectCredential({ ...base, authorization: null, origin: appUrl })).toBe("session");
    expect(selectCredential({ ...base, authorization: null, origin: siteOrigin })).toBe("none");
    expect(
      selectCredential({ ...base, widget: false, authorization: "Bearer x", origin: siteOrigin }),
    ).toBe("none");
  });
});

describe("defineRoute", () => {
  it("runs the handler for a valid Bearer request and echoes the allowed Origin", async () => {
    const calls = { origins: 0, memberships: 0, handler: 0 };
    const route = widgetRoute(makeDeps("REVIEWER", calls), calls);
    const origin = "https://SITE.example.test";
    const res = await route(
      post('{"title":"Hi"}', { authorization: await bearer(), origin }),
      ctx(),
    );
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ title: "Hi", role: "Reviewer", via: "review-token" });
    expect(res.headers.get("access-control-allow-origin")).toBe(origin);
    expect(res.headers.get("vary")).toBe("Origin");
    expect(res.headers.get("access-control-allow-credentials")).toBeNull();
    expect(res.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
    expect(calls).toEqual({ origins: 1, memberships: 1, handler: 1 });
  });

  it("returns 413 before reading anything else", async () => {
    const calls = { origins: 0, memberships: 0, handler: 0 };
    const route = widgetRoute(makeDeps("REVIEWER", calls), calls);
    const big = JSON.stringify({ title: "a".repeat(MAX_BODY_BYTES) });
    const res = await route(
      post(big, { authorization: await bearer(), origin: siteOrigin }),
      ctx(),
    );
    expect(res.status).toBe(413);
    expect((await errorOf(res)).error.code).toBe("payload_too_large");
    expect(calls).toEqual({ origins: 0, memberships: 0, handler: 0 });
  });

  it("returns 403 without CORS headers for a disallowed Origin or missing Project", async () => {
    const calls = { origins: 0, memberships: 0, handler: 0 };
    const route = widgetRoute(makeDeps("REVIEWER", calls), calls);
    const auth = await bearer();
    for (const [origin, pid] of [
      ["https://evil.example.test", projectId],
      [siteOrigin, otherProject],
    ] as const) {
      const res = await route(
        post('{"title":"Hi"}', { authorization: auth, origin }, pid),
        ctx(pid),
      );
      expect(res.status).toBe(403);
      expect((await errorOf(res)).error.code).toBe("origin_not_allowed");
      expect(res.headers.get("access-control-allow-origin")).toBeNull();
    }
    expect(calls.memberships).toBe(0);
    expect(calls.handler).toBe(0);
  });

  it("returns 401 for a missing, wrong-Project or expired token, with CORS headers", async () => {
    const calls = { origins: 0, memberships: 0, handler: 0 };
    const deps = makeDeps("REVIEWER", calls);
    const route = widgetRoute(deps, calls);
    const expired = defineRoute(
      { widget: true, op: "feedback.view", params: ProjectParams, handler: () => json({}) },
      { ...deps, now: () => new Date(now.getTime() + 3600_000) },
    );
    const responses = [
      await route(post('{"title":"Hi"}', { origin: siteOrigin }), ctx()),
      await route(
        post('{"title":"Hi"}', { origin: siteOrigin, authorization: await bearer(otherProject) }),
        ctx(),
      ),
      await expired(post("", { origin: siteOrigin, authorization: await bearer() }), ctx()),
    ];
    for (const res of responses) {
      expect(res.status).toBe(401);
      expect((await errorOf(res)).error.code).toBe("unauthorized");
      expect(res.headers.get("access-control-allow-origin")).toBe(siteOrigin);
    }
    expect(calls.memberships).toBe(0);
    expect(calls.handler).toBe(0);
  });

  it("ignores Session cookies on cross-origin requests (Req 9.8)", async () => {
    const route = defineRoute(
      { widget: true, op: "feedback.view", params: ProjectParams, handler: () => json({}) },
      { ...makeDeps(), sessionUserId: async () => userId },
    );
    const req = (origin?: string) =>
      new Request(`${appUrl}/api/projects/${projectId}/me`, {
        headers: origin ? { origin } : {},
      });
    expect((await route(req(siteOrigin), ctx())).status).toBe(401);
    expect((await route(req(), ctx())).status).toBe(200);
    expect((await route(req(appUrl), ctx())).status).toBe(200);
  });

  it("returns 400 with the invalid field names, before the Membership check", async () => {
    const calls = { origins: 0, memberships: 0, handler: 0 };
    const route = widgetRoute(makeDeps(null, calls), calls);
    const auth = await bearer();
    const res = await route(
      post('{"title":"","extra":1,"count":"x"}', { authorization: auth }),
      ctx(),
    );
    expect(res.status).toBe(400);
    const { error } = await errorOf(res);
    expect(error.code).toBe("validation_failed");
    expect(new Set(error.fields)).toEqual(new Set(["title", "extra", "count"]));
    expect(calls.memberships).toBe(0);

    const badJson = await route(post("{not json", { authorization: auth }), ctx());
    expect((await errorOf(badJson)).error.fields).toEqual(["body"]);

    const badQuery = defineRoute(
      {
        widget: true,
        op: "feedback.view",
        params: ProjectParams,
        query: z.strictObject({ authorId: UuidSchema.optional() }),
        handler: () => json({}),
      },
      makeDeps(),
    );
    const qres = await badQuery(
      new Request(`${appUrl}/api/projects/${projectId}/feedback?authorId=nope&x=1`, {
        headers: { authorization: auth },
      }),
      ctx(),
    );
    expect(qres.status).toBe(400);
    expect(new Set((await errorOf(qres)).error.fields)).toEqual(new Set(["authorId", "x"]));
  });

  it("returns the fixed 404 for a non-member and 403 for a low Role", async () => {
    const auth = await bearer();
    const nonMember = await widgetRoute(makeDeps(null))(
      post('{"title":"Hi"}', { authorization: auth }),
      ctx(),
    );
    expect(nonMember.status).toBe(404);
    expect(await nonMember.json()).toEqual({ error: { code: "not_found", message: "Not found" } });

    const statusRoute = defineRoute(
      { widget: true, op: "feedback.status", params: ProjectParams, handler: () => json({}) },
      makeDeps("REVIEWER"),
    );
    const low = await statusRoute(post("", { authorization: auth }), ctx());
    expect(low.status).toBe(403);
    expect((await errorOf(low)).error.code).toBe("forbidden");
  });

  it("accepts a same-origin Session and a same-origin Bearer token", async () => {
    const route = defineRoute(
      {
        widget: true,
        op: "feedback.view",
        params: ProjectParams,
        handler: ({ principal }) => json({ via: principal.via }),
      },
      { ...makeDeps(), sessionUserId: async () => userId },
    );
    const session = await route(post("", { origin: appUrl }), ctx());
    expect(await session.json()).toEqual({ via: "session" });
    const token = await route(post("", { origin: appUrl, authorization: await bearer() }), ctx());
    expect(await token.json()).toEqual({ via: "review-token" });
    const badToken = await route(post("", { origin: appUrl, authorization: "Bearer x" }), ctx());
    expect(badToken.status).toBe(401);
  });

  describe("resource and archived checks", () => {
    const feedbackId = "44444444-4444-4444-8444-444444444444";
    const params = z.strictObject({ projectId: UuidSchema, feedbackId: UuidSchema });
    const fctx = (fid: string) => ({ params: Promise.resolve({ projectId, feedbackId: fid }) });

    function feedbackRoute(
      op: "feedback.status" | "feedback.view",
      deps: Partial<RouteDeps>,
      calls: Calls,
    ) {
      return defineRoute(
        {
          widget: true,
          op,
          params,
          resource: (p) => ({ kind: "feedback", id: p.feedbackId }),
          handler: () => {
            calls.handler += 1;
            return json({});
          },
        },
        {
          ...deps,
          readResource: async (pid, kind, id) =>
            pid === projectId && kind === "feedback" && id === feedbackId,
        },
      );
    }

    it("gives the fixed 404 for a resource outside the Project, before the Role check", async () => {
      const calls = { origins: 0, memberships: 0, handler: 0 };
      const route = feedbackRoute("feedback.status", makeDeps("REVIEWER", calls), calls);
      const auth = await bearer();
      const foreign = await route(post("", { authorization: auth }), fctx(otherProject));
      expect(foreign.status).toBe(404);
      expect(await foreign.json()).toEqual({ error: { code: "not_found", message: "Not found" } });
      const low = await route(post("", { authorization: auth }), fctx(feedbackId));
      expect(low.status).toBe(403);
      expect(calls.handler).toBe(0);
    });

    it("gives 409 for a write on an archived Project and still serves reads", async () => {
      const calls = { origins: 0, memberships: 0, handler: 0 };
      const deps: Partial<RouteDeps> = {
        ...makeDeps("OWNER", calls),
        readMembership: async () => ({
          role: "OWNER",
          project: { id: projectId, archivedAt: now },
        }),
      };
      const auth = await bearer();
      const write = await feedbackRoute(
        "feedback.status",
        deps,
        calls,
      )(post("", { authorization: auth }), fctx(feedbackId));
      expect(write.status).toBe(409);
      expect((await errorOf(write)).error.code).toBe("project_archived");
      expect(calls.handler).toBe(0);

      const read = await feedbackRoute(
        "feedback.view",
        deps,
        calls,
      )(post("", { authorization: auth }), fctx(feedbackId));
      expect(read.status).toBe(200);
      expect(calls.handler).toBe(1);

      const create = await widgetRoute(deps)(
        post('{"title":"Hi"}', { authorization: auth }),
        ctx(),
      );
      expect(create.status).toBe(409);
    });
  });

  it("does not accept a Bearer token on a non-Widget route", async () => {
    const route = defineRoute(
      { op: "project.settings", params: ProjectParams, handler: () => json({}) },
      makeDeps("OWNER"),
    );
    const res = await route(post("", { authorization: await bearer() }), ctx());
    expect(res.status).toBe(401);
    expect(res.headers.get("vary")).toBeNull();
  });

  it("maps a handler crash to a generic 500 and logs it with the request ID", async () => {
    const logged: string[] = [];
    const route = defineRoute(
      {
        widget: true,
        op: "feedback.view",
        params: ProjectParams,
        handler: () => {
          throw new Error("P2002 Unique constraint failed on passwordHash");
        },
      },
      { ...makeDeps(), logError: (id) => logged.push(id) },
    );
    const res = await route(post("", { authorization: await bearer(), origin: siteOrigin }), ctx());
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).not.toContain("P2002");
    expect(logged).toEqual([res.headers.get("x-request-id")]);
    expect(res.headers.get("access-control-allow-origin")).toBe(siteOrigin);
  });

  it("never looks up the origins of a malformed path projectId (Req 31.1)", async () => {
    const calls: Calls = { origins: 0, memberships: 0, handler: 0 };
    const route = widgetRoute(makeDeps("MEMBER", calls), calls);
    const bad = "1' OR '1'='1";
    const res = await route(
      post(JSON.stringify({ title: "t" }), { origin: siteOrigin }, encodeURIComponent(bad)),
      ctx(bad),
    );
    expect(res.status).toBe(403);
    expect(calls).toEqual({ origins: 0, memberships: 0, handler: 0 });

    // Same-origin: no origin lookup; the path fails Zod with 400 before the Membership read.
    const sessionDeps = { ...makeDeps("MEMBER", calls), sessionUserId: async () => userId };
    const sameOrigin = await widgetRoute(sessionDeps, calls)(
      post(JSON.stringify({ title: "t" }), { origin: appUrl }),
      ctx(bad),
    );
    expect(sameOrigin.status).toBe(400);
    expect((await errorOf(sameOrigin)).error.fields).toEqual(["projectId"]);
    expect(calls).toEqual({ origins: 0, memberships: 0, handler: 0 });
  });

  it("sets a UUID X-Request-Id on every response, errors included", async () => {
    const crash = defineRoute(
      {
        handler: () => {
          throw new Error("boom");
        },
      },
      { ...makeDeps(), sessionUserId: async () => userId },
    );
    const responses = [
      await widgetRoute(makeDeps("MEMBER"))(
        post(JSON.stringify({ title: "t" }), { authorization: await bearer() }),
        ctx(),
      ),
      await widgetRoute(makeDeps())(post("a".repeat(MAX_BODY_BYTES + 1)), ctx()),
      await widgetRoute(makeDeps())(post("{}", { origin: "https://evil.example.test" }), ctx()),
      await widgetRoute(makeDeps())(post("{}"), ctx()),
      await widgetRoute(makeDeps("MEMBER"))(post("{}", { authorization: await bearer() }), ctx()),
      await crash(post("")),
      await definePreflight(["GET"], makeDeps())(
        new Request(`${appUrl}/api/projects/x/feedback`, { method: "OPTIONS" }),
        ctx("x"),
      ),
    ];
    expect(responses.map((r) => r.status)).toEqual([201, 413, 403, 401, 400, 500, 204]);
    for (const res of responses) {
      expect(UuidSchema.safeParse(res.headers.get("x-request-id")).success).toBe(true);
    }
    expect(await responses[5]?.json()).toEqual(INTERNAL_ERROR_BODY);
  });

  it("strips CORS wildcard and credential headers set by a handler", async () => {
    const route = defineRoute(
      {
        widget: true,
        op: "feedback.view",
        params: ProjectParams,
        handler: () =>
          json(
            {},
            {
              headers: {
                "access-control-allow-origin": "*",
                "access-control-allow-credentials": "true",
              },
            },
          ),
      },
      makeDeps(),
    );
    const res = await route(post("", { authorization: await bearer() }), ctx());
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    expect(res.headers.get("access-control-allow-credentials")).toBeNull();
  });
});

describe("definePreflight", () => {
  const preflight = (origin: string | null, pid = projectId) => {
    const headers: Record<string, string> = {
      "access-control-request-method": "POST",
      "access-control-request-headers": "authorization, content-type",
    };
    if (origin !== null) headers.origin = origin;
    return new Request(`${appUrl}/api/projects/${pid}/feedback`, { method: "OPTIONS", headers });
  };
  const allowHeaders = (res: Response) =>
    [...res.headers.keys()].filter((k) => k.startsWith("access-control-"));

  it("answers an allowed origin with 204 and the route's CORS headers", async () => {
    const res = await definePreflight(["GET", "POST"], makeDeps())(preflight(siteOrigin), ctx());
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe(siteOrigin);
    expect(res.headers.get("access-control-allow-methods")).toBe("GET, POST");
    expect(res.headers.get("access-control-allow-headers")).toBe("Authorization, Content-Type");
    expect(res.headers.get("access-control-max-age")).toBe("600");
    expect(res.headers.get("vary")).toBe("Origin");
    expect(res.headers.get("access-control-allow-credentials")).toBeNull();
  });

  it.each([
    ["a disallowed origin", "https://evil.example.test", projectId],
    ["an unknown Project", siteOrigin, otherProject],
    ["no Origin header", null, projectId],
  ])("answers %s with 204 and no Access-Control-* headers", async (_, origin, pid) => {
    const res = await definePreflight(["GET"], makeDeps())(preflight(origin, pid), ctx(pid));
    expect(res.status).toBe(204);
    expect(allowHeaders(res)).toEqual([]);
  });

  it("never looks up the origins of a malformed path projectId", async () => {
    const calls: Calls = { origins: 0, memberships: 0, handler: 0 };
    const res = await definePreflight(["GET"], makeDeps("MEMBER", calls))(
      preflight(siteOrigin, "not-a-uuid"),
      ctx("not-a-uuid"),
    );
    expect(res.status).toBe(204);
    expect(allowHeaders(res)).toEqual([]);
    expect(calls.origins).toBe(0);
  });

  it("answers 204 without CORS headers and logs when the Project lookup fails", async () => {
    const logged: string[] = [];
    const res = await definePreflight(["GET"], {
      ...makeDeps(),
      readProjectOrigins: async () => {
        throw new Error("database down");
      },
      logError: (id) => logged.push(id),
    })(preflight(siteOrigin), ctx());
    expect(res.status).toBe(204);
    expect(allowHeaders(res)).toEqual([]);
    expect(logged).toEqual([res.headers.get("x-request-id")]);
  });
});
