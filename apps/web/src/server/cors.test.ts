// Unit tests for the CORS helpers (Req 9.2 to 9.7, 9.9). Property 18 is tested separately.
import { describe, expect, it } from "vitest";
import { applyCors, corsDecision, preflightHeaders, preflightResponse } from "./cors";

const project = {
  baseUrl: "https://site.example.test/shop",
  allowedOrigins: ["https://site.example.test", "http://localhost:3001"],
};

const corsKeys = (res: Response) =>
  [...res.headers.keys()].filter((k) => k.startsWith("access-control-"));

describe("corsDecision", () => {
  it("returns no-origin without an Origin header, even for a missing Project", () => {
    expect(corsDecision(null, project)).toEqual({ kind: "no-origin" });
    expect(corsDecision(null, null)).toEqual({ kind: "no-origin" });
  });

  it("allows matching origins and keeps the header value unchanged", () => {
    for (const origin of [
      "https://site.example.test",
      "HTTPS://SITE.example.test:443",
      "http://LOCALHOST:3001",
    ]) {
      expect(corsDecision(origin, project)).toEqual({ kind: "allowed", origin });
    }
  });

  it("denies other origins and a missing Project", () => {
    for (const origin of [
      "https://evil.example.test",
      "http://site.example.test",
      "https://site.example.test:8443",
      "http://localhost:3000",
      "null",
      "",
    ]) {
      expect(corsDecision(origin, project)).toEqual({ kind: "denied" });
    }
    expect(corsDecision("https://site.example.test", null)).toEqual({ kind: "denied" });
  });
});

describe("preflightHeaders", () => {
  it("lists the route methods, the two request headers and a 600 s max age", () => {
    expect(preflightHeaders(["GET", "post", "GET"])).toEqual({
      "access-control-allow-methods": "GET, POST",
      "access-control-allow-headers": "Authorization, Content-Type",
      "access-control-max-age": "600",
    });
  });

  it("rejects an empty method list", () => {
    expect(() => preflightHeaders([])).toThrow();
  });
});

describe("applyCors", () => {
  it("echoes an allowed origin with Vary: Origin and drops wildcard and credential headers", () => {
    const res = applyCors(
      new Response("{}", {
        status: 201,
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-credentials": "true",
          vary: "Accept-Encoding",
        },
      }),
      "https://SITE.example.test",
    );
    expect(res.status).toBe(201);
    expect(res.headers.get("access-control-allow-origin")).toBe("https://SITE.example.test");
    expect(res.headers.get("access-control-allow-credentials")).toBeNull();
    expect(res.headers.get("vary")).toBe("Accept-Encoding, Origin");
  });

  it("adds no Access-Control-* header without an allowed origin", () => {
    const res = applyCors(
      new Response(null, { status: 204, headers: { "access-control-allow-origin": "*" } }),
      null,
    );
    expect(corsKeys(res)).toEqual([]);
    expect(res.headers.get("vary")).toBe("Origin");
  });
});

describe("preflightResponse", () => {
  it("answers an allowed origin with 204 and every preflight header", async () => {
    const res = preflightResponse({ kind: "allowed", origin: "http://localhost:3001" }, ["GET"]);
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect(Object.fromEntries(res.headers)).toEqual({
      "access-control-allow-origin": "http://localhost:3001",
      "access-control-allow-methods": "GET",
      "access-control-allow-headers": "Authorization, Content-Type",
      "access-control-max-age": "600",
      vary: "Origin",
    });
  });

  it.each([{ kind: "denied" } as const, { kind: "no-origin" } as const])(
    "answers $kind with 204 and no Access-Control-* header",
    (decision) => {
      const res = preflightResponse(decision, ["GET", "POST"], { "x-request-id": "r1" });
      expect(res.status).toBe(204);
      expect(corsKeys(res)).toEqual([]);
      expect(res.headers.get("x-request-id")).toBe("r1");
    },
  );
});
