// CORS for Widget routes (design "CORS"; Req 9.2 to 9.7, 9.9).
//
// Pure functions, so the response headers can be checked without a database:
// - `corsDecision` compares the `Origin` header with the Project allow-list;
// - `preflightHeaders` builds the extra headers of an allowed preflight;
// - `applyCors` / `applyCorsHeaders` echo an allowed origin with `Vary: Origin`;
// - `preflightResponse` builds the whole 204 preflight answer from a decision.
// `*` and `Access-Control-Allow-Credentials` are never set; any copy a handler sets is removed.
import { isOriginAllowed } from "@pinpoint/shared";

/** Request headers the Widget sends cross-origin (Req 9.6). */
export const PREFLIGHT_ALLOW_HEADERS = "Authorization, Content-Type";
/** `Access-Control-Max-Age` in seconds (Req 9.6). */
export const PREFLIGHT_MAX_AGE_SECONDS = 600;

export type ProjectOrigins = { baseUrl: string; allowedOrigins: string[] };

export type CorsDecision =
  { kind: "no-origin" } | { kind: "denied" } | { kind: "allowed"; origin: string };

/**
 * `no-origin` without an `Origin` header (Req 9.9); `denied` when the Project does not exist or
 * the origin matches neither its Base_URL nor an Allowed_Origins entry (Req 9.2, 9.4, 9.7);
 * otherwise `allowed` with the header value unchanged, to be echoed byte for byte (Req 9.3).
 */
export function corsDecision(origin: string | null, project: ProjectOrigins | null): CorsDecision {
  if (origin === null) return { kind: "no-origin" };
  if (!project || !isOriginAllowed(origin, project.baseUrl, project.allowedOrigins)) {
    return { kind: "denied" };
  }
  return { kind: "allowed", origin };
}

/**
 * The preflight-only headers for an allowed origin: the route's methods,
 * `Authorization, Content-Type` and a 600-second max age (Req 9.6).
 */
export function preflightHeaders(methods: readonly string[]): Record<string, string> {
  if (methods.length === 0) throw new Error("preflightHeaders: a route needs at least one method");
  return {
    "access-control-allow-methods": [...new Set(methods.map((m) => m.toUpperCase()))].join(", "),
    "access-control-allow-headers": PREFLIGHT_ALLOW_HEADERS,
    "access-control-max-age": String(PREFLIGHT_MAX_AGE_SECONDS),
  };
}

/** Removes any wildcard or credential CORS header, so only `applyCorsHeaders` can add one. */
export function stripCorsHeaders(headers: Headers): void {
  headers.delete("access-control-allow-origin");
  headers.delete("access-control-allow-credentials");
}

/**
 * Widget response headers: `Vary: Origin` always, and `Access-Control-Allow-Origin` with the
 * exact origin when `origin` is not null (Req 9.3, 9.5, 9.9).
 */
export function applyCorsHeaders(headers: Headers, origin: string | null): void {
  stripCorsHeaders(headers);
  const vary = headers.get("vary");
  const hasOrigin = vary?.split(",").some((v) => v.trim().toLowerCase() === "origin") ?? false;
  if (!hasOrigin) headers.append("vary", "Origin");
  if (origin !== null) headers.set("access-control-allow-origin", origin);
}

/** A copy of `res` with the Widget CORS headers of `applyCorsHeaders`. */
export function applyCors(res: Response, origin: string | null): Response {
  const headers = new Headers(res.headers);
  applyCorsHeaders(headers, origin);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

/**
 * The answer to a preflight on a Widget route: always 204 with no body. Only an allowed origin
 * gets `Access-Control-Allow-*` headers and the max age (Req 9.6, 9.7).
 */
export function preflightResponse(
  decision: CorsDecision,
  methods: readonly string[],
  extraHeaders: Record<string, string> = {},
): Response {
  const headers = new Headers(extraHeaders);
  if (decision.kind === "allowed") {
    for (const [name, value] of Object.entries(preflightHeaders(methods))) headers.set(name, value);
  }
  applyCorsHeaders(headers, decision.kind === "allowed" ? decision.origin : null);
  return new Response(null, { status: 204, headers });
}
