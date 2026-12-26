import type { Result } from "./result";

/** A page URL produced by `normalizePageUrl` (Req 7). */
export type CanonicalUrl = string & { readonly __brand: "CanonicalUrl" };

/** `scheme://host[:port]` with lowercase scheme and host and no default port (Req 5.4). */
export type Origin = string & { readonly __brand: "Origin" };

export type InvalidPageUrlReason = "empty" | "too_long" | "unparseable" | "unsupported_scheme";

export interface InvalidPageUrl {
  readonly type: "InvalidPageUrl";
  readonly reason: InvalidPageUrlReason;
}

export type InvalidOriginReason =
  "empty" | "wildcard" | "not_an_origin" | "unparseable" | "unsupported_scheme";

export interface InvalidOrigin {
  readonly type: "InvalidOrigin";
  readonly reason: InvalidOriginReason;
}

/** Maximum page URL length accepted by `normalizePageUrl` (Req 7.8, assumed). */
export const MAX_PAGE_URL_LENGTH = 2048;

/**
 * The subset of the WHATWG `URL` interface used here. The shared package compiles with only the
 * ES library (no DOM or Node types), so the global constructor is typed locally. Browsers and
 * Node both provide it.
 */
interface ParsedUrl {
  readonly protocol: string;
  readonly username: string;
  readonly password: string;
  readonly host: string;
  readonly pathname: string;
  readonly search: string;
  readonly hash: string;
}

const WhatwgUrl = (globalThis as unknown as { URL: new (input: string) => ParsedUrl }).URL;

function parseUrl(raw: string): ParsedUrl | null {
  try {
    return new WhatwgUrl(raw);
  } catch {
    return null;
  }
}

function isHttpProtocol(protocol: string): boolean {
  return protocol === "http:" || protocol === "https:";
}

/** Tracking_Parameter names: `utm_*`, `fbclid`, `gclid`, compared case-sensitively (Req 7.2). */
function isTrackingParamName(name: string): boolean {
  return name.startsWith("utm_") || name === "fbclid" || name === "gclid";
}

function decodeParamName(segment: string): string {
  const eq = segment.indexOf("=");
  const rawName = eq === -1 ? segment : segment.slice(0, eq);
  try {
    return decodeURIComponent(rawName);
  } catch {
    return rawName;
  }
}

/** Drops empty and tracking segments, then stable-sorts by decoded name, keeping raw segments. */
function normalizeQuery(search: string): string {
  const raw = search.startsWith("?") ? search.slice(1) : search;
  const kept = raw
    .split("&")
    .filter((segment) => segment !== "")
    .map((segment) => ({ segment, name: decodeParamName(segment) }))
    .filter(({ name }) => !isTrackingParamName(name));
  // Array.prototype.sort is stable (ES2019). Plain `<` compares UTF-16 code units.
  kept.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return kept.map(({ segment }) => segment).join("&");
}

/**
 * Returns the Canonical_URL of an absolute `http` or `https` page URL (Req 7.1 to 7.8): lowercase
 * scheme and host, no default port, no userinfo, path as parsed, tracking parameters removed,
 * remaining raw query segments stable-sorted by decoded name, and no fragment.
 */
export function normalizePageUrl(raw: string): Result<CanonicalUrl, InvalidPageUrl> {
  const fail = (reason: InvalidPageUrlReason): Result<CanonicalUrl, InvalidPageUrl> => ({
    ok: false,
    error: { type: "InvalidPageUrl", reason },
  });
  if (raw.length === 0) return fail("empty");
  if (raw.length > MAX_PAGE_URL_LENGTH) return fail("too_long");
  const url = parseUrl(raw);
  if (!url) return fail("unparseable");
  if (!isHttpProtocol(url.protocol)) return fail("unsupported_scheme");

  // Userinfo and fragment are left out by building the output from the remaining parts.
  const host = url.host.toLowerCase();
  const pathname = url.pathname === "" ? "/" : url.pathname;
  const query = normalizeQuery(url.search);
  const value = `${url.protocol}//${host}${pathname}${query ? `?${query}` : ""}`;
  return { ok: true, value: value as CanonicalUrl };
}

/**
 * Shape check on the raw text: a scheme, `//`, an authority without userinfo, path, query,
 * fragment or backslash, and an optional single trailing `/`.
 */
const ORIGIN_SHAPE = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/?#@\\\s]+\/?$/;

/**
 * Validates and normalizes an Allowed_Origins entry (Req 5.2, 5.4, 5.5). Accepts only
 * `scheme://host[:port]` with an optional single trailing `/`.
 */
export function normalizeOrigin(raw: string): Result<Origin, InvalidOrigin> {
  const fail = (reason: InvalidOriginReason): Result<Origin, InvalidOrigin> => ({
    ok: false,
    error: { type: "InvalidOrigin", reason },
  });
  if (raw.length === 0) return fail("empty");
  if (raw.includes("*")) return fail("wildcard");
  if (!ORIGIN_SHAPE.test(raw)) return fail("not_an_origin");
  const url = parseUrl(raw);
  if (!url) return fail("unparseable");
  if (!isHttpProtocol(url.protocol)) return fail("unsupported_scheme");
  if (url.username !== "" || url.password !== "" || url.pathname !== "/") {
    return fail("not_an_origin");
  }
  if (url.search !== "" || url.hash !== "") return fail("not_an_origin");
  return { ok: true, value: `${url.protocol}//${url.host.toLowerCase()}` as Origin };
}

/**
 * Returns the origin (scheme, host and port) of an absolute `http` or `https` URL, or `null` when
 * the input is not one. Always succeeds for a Canonical_URL.
 */
export function originOf(url: CanonicalUrl): Origin;
export function originOf(url: string): Origin | null;
export function originOf(url: string): Origin | null {
  const parsed = parseUrl(url);
  if (!parsed || !isHttpProtocol(parsed.protocol)) return null;
  return `${parsed.protocol}//${parsed.host.toLowerCase()}` as Origin;
}

/**
 * True when `origin` normalizes to the origin of `baseUrl` or to one of `allowedOrigins`
 * (Req 7.9, 9.2). Invalid entries on either side never match.
 */
export function isOriginAllowed(
  origin: string,
  baseUrl: string,
  allowedOrigins: readonly string[],
): boolean {
  const candidate = normalizeOrigin(origin);
  if (!candidate.ok) return false;
  if (originOf(baseUrl) === candidate.value) return true;
  return allowedOrigins.some((entry) => {
    const normalized = normalizeOrigin(entry);
    return normalized.ok && normalized.value === candidate.value;
  });
}
