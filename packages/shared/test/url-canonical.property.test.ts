// Feature: pinpoint-mvp, Property 11: Canonical form
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { normalizePageUrl } from "../src/index";
import {
  buildPageUrl,
  pageUrlPartsArb,
  rawSegment,
  type PageUrlParts,
  type QueryParam,
} from "./arbitraries/url";

/** Decoded parameter name; malformed percent-encoding falls back to the raw name. */
function decodedName(name: string): string {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

function isTracking(decoded: string): boolean {
  return decoded.startsWith("utm_") || decoded === "fbclid" || decoded === "gclid";
}

/**
 * Kept parameters in expected output order: empty segments (`&&`, or a bare empty name) carry
 * no parameter, tracking parameters are removed, the rest are stable-sorted by decoded name.
 */
function expectedParams(params: readonly QueryParam[]): QueryParam[] {
  return params
    .filter((param) => rawSegment(param) !== "")
    .map((param, index) => ({ param, index, name: decodedName(param.name) }))
    .filter(({ name }) => !isTracking(name))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.index - b.index))
    .map(({ param }) => param);
}

/** Canonical_URL built independently from the generated parts (Req 7.1 to 7.5). */
function expectedCanonical(parts: PageUrlParts): string {
  const port = parts.port.kind === "custom" ? `:${parts.port.port}` : "";
  const path = parts.path === "" ? "/" : parts.path;
  const query = expectedParams(parts.params).map(rawSegment).join("&");
  return `${parts.scheme}://${parts.host.toLowerCase()}${port}${path}${query ? `?${query}` : ""}`;
}

describe("Property 11: canonical form", () => {
  /** **Validates: Requirements 7.1, 7.2, 7.3, 7.4, 7.5** */
  it("normalizePageUrl yields the canonical form of any valid http(s) URL", () => {
    fc.assert(
      fc.property(pageUrlPartsArb, (parts) => {
        const input = buildPageUrl(parts);
        const result = normalizePageUrl(input);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        const out = result.value;

        // 7.1: no fragment.
        expect(out).not.toContain("#");

        // 7.4: lowercase scheme and host, no default port, other ports kept.
        const authority = out.slice(0, out.indexOf("/", out.indexOf("//") + 2));
        expect(authority).toBe(authority.toLowerCase());
        expect(out.startsWith(`${parts.scheme}://`)).toBe(true);

        // 7.2: no `?` when no parameter remains; no tracking parameter remains.
        const kept = expectedParams(parts.params);
        expect(out.includes("?")).toBe(kept.length > 0);
        const search = out.includes("?") ? out.slice(out.indexOf("?") + 1) : "";
        const segments = search === "" ? [] : search.split("&");
        for (const segment of segments) {
          const eq = segment.indexOf("=");
          expect(isTracking(decodedName(eq === -1 ? segment : segment.slice(0, eq)))).toBe(false);
        }

        // 7.3 and 7.5: path as received, every kept raw segment present in sorted, stable order.
        expect(segments).toEqual(kept.map(rawSegment));

        // Full expected form, covering path (with `/` for empty) and port handling.
        expect(out).toBe(expectedCanonical(parts));
      }),
      { numRuns: 300 },
    );
  });
});
