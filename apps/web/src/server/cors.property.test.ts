// Feature: pinpoint-mvp, Property 18: CORS headers
//
// **Validates: Requirements 9.2, 9.3, 9.4, 9.5, 9.6, 9.7, 9.9**
//
// For any `Origin` header (or none), Project (or none) and request kind (preflight or not):
// - `Access-Control-Allow-Origin` is present exactly when the origin is allowed, equal to the
//   header byte for byte, with `Vary: Origin`;
// - `Access-Control-Allow-Origin: *` and `Access-Control-Allow-Credentials` never appear, even when
//   the handler sets them;
// - every preflight is 204, with the route's methods, `Authorization, Content-Type` and a max age
//   of 600 only when allowed, and no `Access-Control-*` header otherwise;
// - a non-preflight request with a present, not allowed origin is 403 without CORS headers and
//   never reaches the handler.
// Checked on the pure functions in cors.ts and on `defineRoute` / `definePreflight` with in-memory
// Project origins. Allowed-ness comes from a reference model written independently of the
// URL_Normalizer: scheme and host compared case-insensitively, omitted port = 80 / 443.
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { applyCors, corsDecision, preflightResponse } from "./cors";
import type { ProjectOrigins } from "./cors";
import { definePreflight, defineRoute, json } from "./http";
import type { RouteDeps } from "./http";

const RUNS = { numRuns: 100 };
const appUrl = "https://app.pinpoint.internal";
const projectId = "22222222-2222-4222-8222-222222222222";
const unknownProject = "33333333-3333-4333-8333-333333333333";

// ---------------------------------------------------------------------------------------------
// Generators and reference model

type Scheme = "http" | "https";
type Port = { kind: "none" } | { kind: "default" } | { kind: "custom"; port: number };
type OriginParts = { scheme: Scheme; host: string; port: Port };

const DEFAULT_PORT: Record<Scheme, number> = { http: 80, https: 443 };
// A small pool, so request origins often hit an Allowed_Origins entry or a near miss.
const HOSTS = ["site.test", "other.test", "a1.example.com", "localhost", "127.0.0.1"];
const CUSTOM_PORTS = [3000, 8080, 8443];

const partsArb: fc.Arbitrary<OriginParts> = fc.record({
  scheme: fc.constantFrom<Scheme>("http", "https"),
  host: fc.constantFrom(...HOSTS),
  port: fc.oneof(
    fc.constant<Port>({ kind: "none" }),
    fc.constant<Port>({ kind: "default" }),
    fc.constantFrom(...CUSTOM_PORTS).map((port): Port => ({ kind: "custom", port })),
  ),
});

const effectivePort = (p: OriginParts) =>
  p.port.kind === "custom" ? p.port.port : DEFAULT_PORT[p.scheme];
const keyOf = (p: OriginParts) => `${p.scheme}://${p.host}:${effectivePort(p)}`;

function recase(s: string, flags: readonly boolean[]): string {
  return Array.from(s)
    .map((c, i) => (flags[i % flags.length] ? c.toUpperCase() : c.toLowerCase()))
    .join("");
}

/** The origin as a browser or attacker may write it: mixed case, optional explicit port. */
function writeOrigin(p: OriginParts, flags: readonly boolean[]): string {
  const port =
    p.port.kind === "none"
      ? ""
      : `:${p.port.kind === "custom" ? p.port.port : DEFAULT_PORT[p.scheme]}`;
  return `${recase(p.scheme, flags)}://${recase(p.host, [...flags].reverse())}${port}`;
}

/** A stored Allowed_Origins entry: lowercase, default port omitted. */
function storedOrigin(p: OriginParts): string {
  return `${p.scheme}://${p.host}${p.port.kind === "custom" ? `:${p.port.port}` : ""}`;
}

/** Header values that never match: not an origin, a wildcard, or with path, query or userinfo. */
const invalidOriginArb = fc.constantFrom(
  "",
  "null",
  "*",
  "https://*.site.test",
  "https://site.test/path",
  "https://site.test?x=1",
  "https://user@site.test",
  "ftp://site.test",
  "site.test",
);

type OriginCase =
  | { kind: "none" }
  | { kind: "valid"; header: string; key: string }
  | { kind: "invalid"; header: string };

type Scenario = {
  project: { base: OriginParts; allowed: OriginParts[] } | null;
  origin: OriginCase;
  methods: string[];
};

const caseFlagsArb = fc.array(fc.boolean(), { minLength: 1, maxLength: 8 });

const scenarioArb: fc.Arbitrary<Scenario> = fc
  .record({
    project: fc.option(
      fc.record({ base: partsArb, allowed: fc.array(partsArb, { maxLength: 3 }) }),
      { freq: 6 },
    ),
    methods: fc.subarray(["GET", "POST", "PATCH", "PUT", "DELETE"], { minLength: 1 }),
  })
  .chain(({ project, methods }) => {
    const known = project ? [project.base, ...project.allowed] : [];
    const validFrom = (parts: fc.Arbitrary<OriginParts>) =>
      fc
        .tuple(parts, caseFlagsArb)
        .map(([p, flags]): OriginCase => ({
          kind: "valid",
          header: writeOrigin(p, flags),
          key: keyOf(p),
        }));
    const origin: fc.Arbitrary<OriginCase> = fc.oneof(
      { weight: 1, arbitrary: fc.constant<OriginCase>({ kind: "none" }) },
      { weight: 3, arbitrary: validFrom(partsArb) },
      ...(known.length > 0 ? [{ weight: 3, arbitrary: validFrom(fc.constantFrom(...known)) }] : []),
      {
        weight: 1,
        arbitrary: invalidOriginArb.map((header): OriginCase => ({ kind: "invalid", header })),
      },
    );
    return origin.map((o): Scenario => ({ project, origin: o, methods }));
  });

function projectOrigins(s: Scenario): ProjectOrigins | null {
  if (!s.project) return null;
  return {
    baseUrl: `${writeOrigin(s.project.base, [false])}/app/index.html`,
    allowedOrigins: s.project.allowed.map(storedOrigin),
  };
}

function headerOf(s: Scenario): string | null {
  return s.origin.kind === "none" ? null : s.origin.header;
}

/** Reference: the exact header value to echo, or "denied", or null without an `Origin`. */
function expected(s: Scenario): string | "denied" | null {
  if (s.origin.kind === "none") return null;
  if (s.origin.kind === "invalid" || !s.project) return "denied";
  const keys = new Set([s.project.base, ...s.project.allowed].map(keyOf));
  return keys.has(s.origin.key) ? s.origin.header : "denied";
}

// ---------------------------------------------------------------------------------------------
// Assertions shared by both levels

const corsKeys = (res: Response) =>
  [...res.headers.keys()].filter((k) => k.startsWith("access-control-"));

function expectNeverWildcardOrCredentials(res: Response) {
  expect(res.headers.get("access-control-allow-origin")).not.toBe("*");
  expect(res.headers.has("access-control-allow-credentials")).toBe(false);
}

function expectPreflight(res: Response, s: Scenario) {
  const want = expected(s);
  expect(res.status).toBe(204);
  expect(res.body).toBeNull();
  expectNeverWildcardOrCredentials(res);
  if (want === null || want === "denied") {
    expect(corsKeys(res)).toEqual([]);
    return;
  }
  expect(res.headers.get("access-control-allow-origin")).toBe(want);
  expect(res.headers.get("vary")).toBe("Origin");
  const methods = (res.headers.get("access-control-allow-methods") ?? "").split(", ");
  expect(new Set(methods)).toEqual(new Set(s.methods));
  expect(methods).toHaveLength(s.methods.length);
  expect(res.headers.get("access-control-allow-headers")).toBe("Authorization, Content-Type");
  expect(res.headers.get("access-control-max-age")).toBe("600");
}

/** A handler response that tries to send a wildcard and credentials. */
function hostileResponse(status: number): Response {
  return json(
    { ok: true },
    {
      status,
      headers: {
        "access-control-allow-origin": "*",
        "access-control-allow-credentials": "true",
      },
    },
  );
}

const statusArb = fc.constantFrom(200, 201, 400, 404, 500);

// ---------------------------------------------------------------------------------------------

describe("Property 18: CORS headers", () => {
  it("pure functions: decision, preflight and response headers follow the allow-list", () => {
    fc.assert(
      fc.property(scenarioArb, statusArb, (s, status) => {
        const want = expected(s);
        const decision = corsDecision(headerOf(s), projectOrigins(s));
        if (want === null) expect(decision).toEqual({ kind: "no-origin" });
        else if (want === "denied") expect(decision).toEqual({ kind: "denied" });
        else expect(decision).toEqual({ kind: "allowed", origin: want });

        expectPreflight(preflightResponse(decision, s.methods), s);

        const res = applyCors(
          hostileResponse(status),
          decision.kind === "allowed" ? decision.origin : null,
        );
        expect(res.status).toBe(status);
        expectNeverWildcardOrCredentials(res);
        expect(res.headers.get("vary")).toBe("Origin");
        expect(res.headers.get("access-control-allow-origin")).toBe(
          want === null || want === "denied" ? null : want,
        );
      }),
      RUNS,
    );
  });

  it("defineRoute and definePreflight: status and headers for every origin and Project", async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, statusArb, async (s, status) => {
        const want = expected(s);
        const origins = projectOrigins(s);
        let handlerCalls = 0;
        const deps: Partial<RouteDeps> = {
          appUrl: () => appUrl,
          readProjectOrigins: async (pid) => (pid === projectId ? origins : null),
          logError: () => undefined,
        };
        // Without a Project, the request names an ID that has none.
        const pid = s.project ? projectId : unknownProject;
        const ctx = { params: Promise.resolve({ projectId: pid }) };
        const url = `${appUrl}/api/projects/${pid}/feedback`;
        const header = headerOf(s);

        const preflightHeaders: Record<string, string> = {
          "access-control-request-method": s.methods[0] ?? "GET",
          "access-control-request-headers": "authorization, content-type",
        };
        if (header !== null) preflightHeaders.origin = header;
        const pre = await definePreflight(s.methods, deps)(
          new Request(url, { method: "OPTIONS", headers: preflightHeaders }),
          ctx,
        );
        expectPreflight(pre, s);

        const route = defineRoute(
          {
            widget: true,
            auth: "none",
            handler: () => {
              handlerCalls += 1;
              return hostileResponse(status);
            },
          },
          deps,
        );
        const res = await route(
          new Request(url, { headers: header === null ? {} : { origin: header } }),
          ctx,
        );
        expectNeverWildcardOrCredentials(res);
        if (want === "denied") {
          expect(res.status).toBe(403);
          expect(corsKeys(res)).toEqual([]);
          expect(handlerCalls).toBe(0);
        } else {
          expect(res.status).toBe(status);
          expect(handlerCalls).toBe(1);
          expect(res.headers.get("access-control-allow-origin")).toBe(want);
          expect(res.headers.get("vary")).toBe("Origin");
          if (want === null) expect(corsKeys(res)).toEqual([]);
        }
      }),
      RUNS,
    );
  });
});
