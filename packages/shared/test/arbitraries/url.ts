// fast-check generators for page URLs and origins, shared by the URL_Normalizer property tests
// (Properties 7, 11, 12, 13, 14).
//
// Every character produced here is one the WHATWG parser keeps unchanged in the path, query and
// fragment, so a generated raw query segment equals the segment the parser exposes in `search`.
import * as fc from "fast-check";

export type Scheme = "http" | "https";

export const DEFAULT_PORTS: Readonly<Record<Scheme, number>> = { http: 80, https: 443 };

/** Upper- or lower-cases each character of `s` independently, driven by `flags`. */
export function recase(s: string, flags: readonly boolean[]): string {
  if (flags.length === 0) return s;
  return Array.from(s)
    .map((c, i) => (flags[i % flags.length] ? c.toUpperCase() : c.toLowerCase()))
    .join("");
}

/** Arbitrary letter-case variation of `s`. */
export const recased = (s: string): fc.Arbitrary<string> =>
  fc.array(fc.boolean(), { minLength: 1, maxLength: 16 }).map((flags) => recase(s, flags));

const ALNUM = "abcdefghijklmnopqrstuvwxyz0123456789".split("");
const LETTERS = "abcdefghijklmnopqrstuvwxyz".split("");
const UNRESERVED = [...ALNUM, ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ".split(""), "-", ".", "_", "~"];

/** Percent-encoded sequences. `%E0` alone is malformed UTF-8 and makes decodeURIComponent throw. */
export const PERCENT_ENCODINGS = ["%20", "%41", "%C3%A9", "%2F", "%26", "%3D", "%E0"] as const;

const text = (
  chars: readonly string[],
  opts: { minLength?: number; maxLength?: number; percent?: boolean } = {},
): fc.Arbitrary<string> => {
  const unit = opts.percent
    ? fc.oneof(
        { weight: 6, arbitrary: fc.constantFrom(...chars) },
        fc.constantFrom(...PERCENT_ENCODINGS),
      )
    : fc.constantFrom(...chars);
  return fc
    .array(unit, { minLength: opts.minLength ?? 0, maxLength: opts.maxLength ?? 8 })
    .map((parts) => parts.join(""));
};

// ---------------------------------------------------------------------------------------------
// Scheme, host, port, userinfo
// ---------------------------------------------------------------------------------------------

export const schemeArb: fc.Arbitrary<Scheme> = fc.constantFrom("http", "https");

/** Lowercase host: DNS-style name with an alphabetic TLD, `localhost`, or an IPv4 address. */
export const lowerHostArb: fc.Arbitrary<string> = fc.oneof(
  {
    weight: 8,
    arbitrary: fc
      .tuple(
        fc.array(text(ALNUM, { minLength: 1, maxLength: 8 }), { minLength: 1, maxLength: 3 }),
        text(LETTERS, { minLength: 2, maxLength: 6 }),
      )
      .map(([labels, tld]) => [...labels, tld].join(".")),
  },
  fc.constant("localhost"),
  fc.ipV4(),
);

export type PortChoice = { kind: "none" } | { kind: "default" } | { kind: "custom"; port: number };

/** No port, the scheme's default port written explicitly, or a non-default port. */
export const portChoiceArb = (scheme: Scheme): fc.Arbitrary<PortChoice> =>
  fc.oneof(
    fc.constant<PortChoice>({ kind: "none" }),
    fc.constant<PortChoice>({ kind: "default" }),
    fc
      .integer({ min: 1, max: 65535 })
      .filter((port) => port !== DEFAULT_PORTS[scheme])
      .map((port): PortChoice => ({ kind: "custom", port })),
  );

export function portSuffix(scheme: Scheme, port: PortChoice): string {
  if (port.kind === "none") return "";
  if (port.kind === "default") return `:${DEFAULT_PORTS[scheme]}`;
  return `:${port.port}`;
}

export const userinfoArb: fc.Arbitrary<string> = fc
  .tuple(text(ALNUM, { minLength: 1, maxLength: 6 }), fc.option(text(ALNUM, { maxLength: 6 })))
  .map(([user, pass]) => (pass === null ? `${user}@` : `${user}:${pass}@`));

// ---------------------------------------------------------------------------------------------
// Path
// ---------------------------------------------------------------------------------------------

/** Mixed-case path segment, possibly percent-encoded. Never `.` or `..`. */
export const pathSegmentArb: fc.Arbitrary<string> = text(UNRESERVED, {
  minLength: 1,
  maxLength: 8,
  percent: true,
}).filter((s) => s !== "." && s !== "..");

/** Empty path, or `/`-joined segments with an optional trailing slash. */
export const pathArb: fc.Arbitrary<string> = fc.oneof(
  fc.constant(""),
  fc.constant("/"),
  fc
    .tuple(fc.array(pathSegmentArb, { minLength: 1, maxLength: 4 }), fc.boolean())
    .map(([segments, trailing]) => `/${segments.join("/")}${trailing ? "/" : ""}`),
);

// ---------------------------------------------------------------------------------------------
// Query parameters
// ---------------------------------------------------------------------------------------------

/** Tracking_Parameter names (Req 7.2), including a percent-encoded spelling of `utm_source`. */
export const trackingParamNameArb: fc.Arbitrary<string> = fc.oneof(
  fc.constantFrom(
    "utm_source",
    "utm_medium",
    "utm_campaign",
    "utm_",
    "fbclid",
    "gclid",
    "%75tm_term",
  ),
  text(UNRESERVED, { minLength: 1, maxLength: 6 }).map((rest) => `utm_${rest}`),
);

/** Names that look like Tracking_Parameters but are not (case, prefix and suffix variations). */
export const nearMissParamNameArb: fc.Arbitrary<string> = fc.constantFrom(
  "UTM_source",
  "Utm_source",
  "utm",
  "utmsource",
  "utm-source",
  "xutm_source",
  "_utm_source",
  "FBCLID",
  "Fbclid",
  "fbclid_",
  "fbclid2",
  "gclidx",
  "GCLID",
  "gcl",
);

/** Small pool of ordinary names so that duplicate names occur often. */
export const ordinaryParamNameArb: fc.Arbitrary<string> = fc.oneof(
  {
    weight: 3,
    arbitrary: fc.constantFrom("a", "b", "B", "id", "page", "q", "sort", "%41", "%C3%A9", "%E0x"),
  },
  text(UNRESERVED, { minLength: 1, maxLength: 6, percent: true }),
);

/** Any non-tracking parameter name: ordinary, near-miss or empty. */
export const keptParamNameArb: fc.Arbitrary<string> = fc.oneof(
  { weight: 6, arbitrary: ordinaryParamNameArb },
  { weight: 2, arbitrary: nearMissParamNameArb },
  fc.constant(""),
);

export const paramNameArb: fc.Arbitrary<string> = fc.oneof(
  { weight: 3, arbitrary: keptParamNameArb },
  trackingParamNameArb,
);

/** A raw query segment: `name`, `name=` or `name=value`. */
export type QueryParam = { name: string; value: string | null };

export const paramValueArb: fc.Arbitrary<string> = fc.oneof(
  fc.constant(""),
  text([...UNRESERVED, "+", ",", ":", "@", "/", "?", "="], {
    minLength: 1,
    maxLength: 8,
    percent: true,
  }),
);

export const queryParamArb = (
  nameArb: fc.Arbitrary<string> = paramNameArb,
): fc.Arbitrary<QueryParam> =>
  fc.record({ name: nameArb, value: fc.option(paramValueArb, { freq: 4 }) });

export function rawSegment(param: QueryParam): string {
  return param.value === null ? param.name : `${param.name}=${param.value}`;
}

/** Joins segments with `&`, inserting `emptySegments` extra `&` at the given positions. */
export function buildQuery(
  params: readonly QueryParam[],
  emptySegmentsAt: readonly number[] = [],
): string {
  const segments = params.map(rawSegment);
  for (const at of emptySegmentsAt) segments.splice(Math.min(at, segments.length), 0, "");
  return segments.join("&");
}

// ---------------------------------------------------------------------------------------------
// Fragment and whole page URLs
// ---------------------------------------------------------------------------------------------

/** Fragment text (without `#`), including characters that look like query syntax. */
export const fragmentArb: fc.Arbitrary<string> = text([...UNRESERVED, "?", "&", "=", "/", "#"], {
  maxLength: 10,
});

export interface PageUrlParts {
  scheme: Scheme;
  /** Host as written in the URL (mixed case). */
  host: string;
  port: PortChoice;
  /** `user[:pass]@` or empty. */
  userinfo: string;
  path: string;
  params: QueryParam[];
  /** Positions at which empty `&&` segments are inserted. */
  emptySegmentsAt: number[];
  /** `true` writes a `?` even when there are no segments. */
  forceQuestionMark: boolean;
  /** Fragment text without `#`, or `null` for no fragment. */
  fragment: string | null;
  /** Letter-case flags applied to the scheme. */
  schemeCase: boolean[];
}

export const pageUrlPartsArb: fc.Arbitrary<PageUrlParts> = schemeArb.chain((scheme) =>
  fc.record({
    scheme: fc.constant(scheme),
    host: lowerHostArb.chain(recased),
    port: portChoiceArb(scheme),
    userinfo: fc.oneof({ weight: 4, arbitrary: fc.constant("") }, userinfoArb),
    path: pathArb,
    params: fc.array(queryParamArb(), { maxLength: 6 }),
    emptySegmentsAt: fc.array(fc.nat({ max: 6 }), { maxLength: 2 }),
    forceQuestionMark: fc.boolean(),
    fragment: fc.option(fragmentArb),
    schemeCase: fc.array(fc.boolean(), { minLength: 1, maxLength: 5 }),
  }),
);

export function buildPageUrl(parts: PageUrlParts): string {
  const query = buildQuery(parts.params, parts.emptySegmentsAt);
  const search = query !== "" || parts.forceQuestionMark ? `?${query}` : "";
  const hash = parts.fragment === null ? "" : `#${parts.fragment}`;
  return (
    `${recase(parts.scheme, parts.schemeCase)}://${parts.userinfo}${parts.host}` +
    `${portSuffix(parts.scheme, parts.port)}${parts.path}${search}${hash}`
  );
}

/** Valid absolute `http` or `https` page URLs within the 2,048-character limit. */
export const pageUrlArb: fc.Arbitrary<string> = pageUrlPartsArb.map(buildPageUrl);

/** Inputs that `normalizePageUrl` must reject (Req 7.8). */
export const invalidPageUrlArb: fc.Arbitrary<string> = fc.oneof(
  fc.constant(""),
  // Relative references.
  fc.oneof(
    pathArb.filter((p) => p !== ""),
    fc.constantFrom("page", "?a=1", "#top", "//host.test/x", "./a", "../b"),
  ),
  // Non-http(s) schemes.
  fc
    .tuple(
      fc.constantFrom("ftp", "file", "ws", "wss", "mailto", "javascript", "data", "httpx"),
      lowerHostArb,
    )
    .map(([scheme, host]) => `${scheme}://${host}/`),
  // Unparseable.
  fc.constantFrom(
    "http://",
    "https://",
    "http://exa mple.test/",
    "http://[::1/",
    "http://host:99999/",
    "::::",
  ),
  // Longer than 2,048 characters.
  pageUrlArb.map((u) => {
    const base = u.split("#")[0] ?? u;
    return `${base}${base.includes("?") ? "&" : "?"}x=${"a".repeat(2049)}`;
  }),
);

// ---------------------------------------------------------------------------------------------
// Origins
// ---------------------------------------------------------------------------------------------

export interface OriginParts {
  scheme: Scheme;
  /** Lowercase host. */
  host: string;
  port: PortChoice;
  schemeCase: boolean[];
  hostCase: boolean[];
  trailingSlash: boolean;
}

export const originPartsArb: fc.Arbitrary<OriginParts> = schemeArb.chain((scheme) =>
  fc.record({
    scheme: fc.constant(scheme),
    host: lowerHostArb,
    port: portChoiceArb(scheme),
    schemeCase: fc.array(fc.boolean(), { minLength: 1, maxLength: 5 }),
    hostCase: fc.array(fc.boolean(), { minLength: 1, maxLength: 8 }),
    trailingSlash: fc.boolean(),
  }),
);

/** The origin as written: mixed case, optional default port, optional trailing `/`. */
export function buildOrigin(parts: OriginParts): string {
  return (
    `${recase(parts.scheme, parts.schemeCase)}://${recase(parts.host, parts.hostCase)}` +
    `${portSuffix(parts.scheme, parts.port)}${parts.trailingSlash ? "/" : ""}`
  );
}

/** The expected `normalizeOrigin` output for `parts`. */
export function expectedOrigin(parts: OriginParts): string {
  const port = parts.port.kind === "custom" ? `:${parts.port.port}` : "";
  return `${parts.scheme}://${parts.host}${port}`;
}

export const originArb: fc.Arbitrary<string> = originPartsArb.map(buildOrigin);

/** Origin-like strings that `normalizeOrigin` must reject (Req 5.5). */
export const invalidOriginArb: fc.Arbitrary<string> = fc.oneof(
  // Path.
  fc
    .tuple(originPartsArb, pathSegmentArb)
    .map(([p, seg]) => `${buildOrigin({ ...p, trailingSlash: false })}/${seg}`),
  fc.constantFrom("http://host.test//", "https://host.test/./"),
  // Query or fragment, including empty ones.
  fc
    .tuple(originPartsArb, fc.constantFrom("?", "#"), text(ALNUM, { maxLength: 4 }))
    .map(([p, mark, rest]) => `${buildOrigin(p)}${mark}${rest}`),
  // Userinfo.
  fc
    .tuple(originPartsArb, userinfoArb)
    .map(([p, info]) => buildOrigin(p).replace("://", `://${info}`)),
  // Wildcards.
  fc.constantFrom("*", "https://*.host.test", "http://*", "*.host.test"),
  // Non-http(s) schemes.
  fc
    .tuple(fc.constantFrom("ftp", "file", "ws", "wss", "chrome-extension"), lowerHostArb)
    .map(([scheme, host]) => `${scheme}://${host}`),
  // Not absolute.
  fc.constantFrom("", "host.test", "//host.test", "null", "http:host.test"),
);
