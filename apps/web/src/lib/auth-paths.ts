// Sign-in return paths and the Dashboard redirect helpers (design "Dashboard and
// Review_Workspace pages"; Req 4.7, 4.12).
//
// Everything here is pure and has no Next.js or Node imports, so `proxy.ts`, Server Components,
// Server Actions and tests share one implementation.

/** Where a User lands after sign-in or registration when there is no usable return path. */
export const DEFAULT_SIGNED_IN_PATH = "/projects";

/** The sign-in page. */
export const LOGIN_PATH = "/login";

/** Query parameter on `/login` that carries the requested route. */
export const CALLBACK_PARAM = "callbackUrl";

/**
 * Request header `proxy.ts` sets to the requested path and query, so the Dashboard layout can
 * build the same `/login?callbackUrl=` redirect. Proxy overwrites any client-supplied value, and
 * the value only ever passes through `safeCallbackPath`, so a forged header cannot redirect
 * off-site.
 */
export const REQUEST_PATH_HEADER = "x-pinpoint-request-path";

/** Paths guarded by `proxy.ts` and the `(dashboard)` layout. Keep in sync with the matcher. */
export const DASHBOARD_PATH_PREFIXES = ["/projects", "/account"] as const;

// C0 controls and DEL. The URL parser silently strips tabs and newlines, so `/\t/evil.test`
// would become protocol-relative. The origin check below also catches that; this is a second
// line of defence and keeps header-unsafe characters out of `Location`.
function hasControlChar(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c <= 0x1f || c === 0x7f) return true;
  }
  return false;
}
// A leading percent-encoded `/` or `\` (`/%2F/evil.test`) decodes to a protocol-relative path
// if any later step decodes the path before redirecting.
const ENCODED_SLASH_START = /^\/%(2f|5c)/i;

/**
 * Returns `input` when it is a relative path on `appOrigin`, otherwise `/projects` (Req 4.7).
 *
 * Accepted: strings that start with `/` but not `//` or `/\`, contain no control characters, do
 * not start with an encoded slash (`/%2F`, `/%5C`), and resolve against `appOrigin` to a URL on
 * that origin whose path does not start with `//`. Everything else, including absolute URLs,
 * `//host`, `/\host`, `javascript:` and non-strings, gives the default.
 */
export function safeCallbackPath(input: unknown, appOrigin: string): string {
  if (typeof input !== "string") return DEFAULT_SIGNED_IN_PATH;
  // The URL parser treats `\` as `/`, so `/\evil.test` is protocol-relative.
  if (!input.startsWith("/") || input.startsWith("//") || input.startsWith("/\\")) {
    return DEFAULT_SIGNED_IN_PATH;
  }
  if (hasControlChar(input) || ENCODED_SLASH_START.test(input)) return DEFAULT_SIGNED_IN_PATH;
  let origin: string;
  try {
    origin = new URL(appOrigin).origin;
  } catch {
    return DEFAULT_SIGNED_IN_PATH;
  }
  let resolved: URL;
  try {
    resolved = new URL(input, origin);
  } catch {
    return DEFAULT_SIGNED_IN_PATH;
  }
  if (resolved.origin !== origin) return DEFAULT_SIGNED_IN_PATH;
  // Dot segments can collapse `/a/..//evil.test` into a `//` path; refuse those too.
  if (resolved.pathname.startsWith("//")) return DEFAULT_SIGNED_IN_PATH;
  return input;
}

function withCallback(base: string, pathAndSearch: string | null | undefined): string {
  if (pathAndSearch === null || pathAndSearch === undefined || pathAndSearch === "") {
    return base;
  }
  return `${base}?${new URLSearchParams({ [CALLBACK_PARAM]: pathAndSearch }).toString()}`;
}

/** `/login?callbackUrl=<pathAndSearch>`, or plain `/login` when there is nothing to return to. */
export function loginPathFor(pathAndSearch: string | null | undefined): string {
  return withCallback(LOGIN_PATH, pathAndSearch);
}

/** The registration page. */
export const REGISTER_PATH = "/register";

/**
 * `/register?callbackUrl=<pathAndSearch>`, or plain `/register` when there is nothing to return
 * to or the return path is the default, so the visitor comes back after registering (Req 22.4).
 */
export function registerPathFor(pathAndSearch: string | null | undefined): string {
  return withCallback(
    REGISTER_PATH,
    pathAndSearch === DEFAULT_SIGNED_IN_PATH ? null : pathAndSearch,
  );
}

/** True when `pathname` is a Dashboard route (Req 4.7, 24.6). */
export function isDashboardPath(pathname: string): boolean {
  return DASHBOARD_PATH_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

/**
 * True when one of the cookie names is an Auth.js session cookie, plain or `__Secure-`
 * prefixed, whole or chunked (`.0`, `.1`, ...). Presence only; the value is not verified.
 */
export function hasSessionCookie(cookieNames: Iterable<string>): boolean {
  for (const name of cookieNames) {
    const base = name.startsWith("__Secure-") ? name.slice("__Secure-".length) : name;
    if (base === "authjs.session-token" || /^authjs\.session-token\.\d+$/.test(base)) return true;
  }
  return false;
}
