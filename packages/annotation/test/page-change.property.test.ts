// @vitest-environment node
// Feature: pinpoint-mvp, Property 16: Page changes trigger fetches only on Canonical_URL change
//
// For any sequence of raw URLs passed to `FeedbackStore.setPageUrl`, the number of Feedback list
// requests equals the number of positions where the Canonical_URL differs from the previous one,
// and Pins from the previous Page are cleared exactly at those positions.
//
// **Validates: Requirements 7.11, 7.12**
import {
  normalizePageUrl,
  type Anchor,
  type CanonicalUrl,
  type FeedbackDTO,
} from "@pinpoint/shared";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createFeedbackStore } from "../src/feedback-store";
import type { ApiClient } from "../src/hosts";

type Target = { anchorId: string };

const anchorFor = (id: string): Anchor => ({
  version: 1,
  tagName: "button",
  selector: `#${id}`,
  stableAttributes: { id },
  ariaLabel: null,
  textExcerpt: "Buy",
  relativeX: 0.5,
  relativeY: 0.5,
  viewportWidth: 1280,
  viewportHeight: 800,
});

/** One located Feedback per Page, so every loaded Page has a Pin that a change must clear. */
function feedbackFor(url: string, n: number): FeedbackDTO {
  const id = `f${n}`;
  return {
    id,
    projectId: "p",
    pageId: url,
    canonicalUrl: url,
    authorId: "u",
    authorName: "U",
    title: `Title ${id}`,
    body: "Body",
    category: "Other",
    status: "Open",
    anchor: anchorFor(id),
    createdAt: "2026-01-01T00:00:00.000Z",
    resolvedAt: null,
    priority: "None",
    environment: null,
    pinNumber: 1,
    contentVersion: 1,
    editedAt: null,
  };
}

function recordingApi() {
  const calls: string[] = [];
  const api: Pick<ApiClient, "listPageFeedback"> = {
    listPageFeedback(url) {
      calls.push(url);
      return Promise.resolve({ ok: true, data: [feedbackFor(url, calls.length)] });
    },
  };
  return { api, calls };
}

const resolve = (anchor: Anchor): Target => ({ anchorId: anchor.stableAttributes.id ?? "" });

// The stub answers with already-resolved promises, so draining microtasks is enough.
const flush = () => new Promise((r) => setImmediate(r));

// Small pools so that consecutive URLs often share a Canonical_URL.
const hostArb = fc.constantFrom("example.test", "shop.example.test", "localhost");
const pathArb = fc.constantFrom("", "/", "/a", "/a/", "/A", "/b/c");
const keptQueryArb = fc.constantFrom("", "page=1", "page=2", "q=x&page=1", "page=1&q=x");

/**
 * Raw spellings that keep the Canonical_URL: letter case of scheme and host, explicit default
 * port, Tracking_Parameters, empty query segments and fragments (Req 7.12).
 */
const pageUrlArb: fc.Arbitrary<string> = fc
  .record({
    https: fc.boolean(),
    upperScheme: fc.boolean(),
    upperHost: fc.boolean(),
    defaultPort: fc.boolean(),
    host: hostArb,
    path: pathArb,
    query: keptQueryArb,
    tracking: fc.subarray(["utm_source=mail", "fbclid=1", "gclid=2", "utm_campaign=x"]),
    fragment: fc.option(fc.constantFrom("", "top", "a?b=1")),
  })
  .map((p) => {
    const scheme = p.https ? "https" : "http";
    const port = p.defaultPort ? (p.https ? ":443" : ":80") : "";
    const segments = [p.query, ...p.tracking].filter((s) => s !== "");
    const search = segments.length > 0 ? `?${segments.join("&")}` : "";
    const hash = p.fragment === null ? "" : `#${p.fragment}`;
    return (
      `${p.upperScheme ? scheme.toUpperCase() : scheme}://` +
      `${p.upperHost ? p.host.toUpperCase() : p.host}${port}${p.path}${search}${hash}`
    );
  });

/** Inputs `setPageUrl` ignores. */
const invalidUrlArb = fc.constantFrom(
  "",
  "not a url",
  "/relative",
  "ftp://example.test/",
  "http://",
);

const rawUrlArb = fc.oneof({ weight: 9, arbitrary: pageUrlArb }, invalidUrlArb);

describe("Property 16: Page changes trigger fetches only on Canonical_URL change", () => {
  it("requests and clears Pins exactly where the Canonical_URL changes", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(rawUrlArb, { minLength: 1, maxLength: 12 }), async (rawUrls) => {
        const { api, calls } = recordingApi();
        const store = createFeedbackStore({ api, resolve });
        let previous: CanonicalUrl | null = null;
        const expectedCalls: string[] = [];

        for (const raw of rawUrls) {
          const normalized = normalizePageUrl(raw);
          const expectChange = normalized.ok && normalized.value !== previous;
          const itemsBefore = store.items();
          const locatedBefore = store.located;

          expect(store.setPageUrl(raw)).toBe(expectChange);

          if (expectChange) {
            previous = normalized.value;
            expectedCalls.push(normalized.value);
            // Previous Page's Pins are cleared synchronously, before the new list arrives.
            expect(store.items()).toEqual([]);
            expect(store.located.size).toBe(0);
          } else {
            expect(store.items()).toEqual(itemsBefore);
            expect(store.located).toBe(locatedBefore);
          }
          expect(store.canonicalUrl).toBe(previous);
          expect(calls).toEqual(expectedCalls);

          await flush();
          // Once loaded, the current Page has exactly its own Pin.
          if (previous !== null) {
            expect(store.items().map((i) => i.feedback.canonicalUrl)).toEqual([previous]);
            expect(store.located.size).toBe(1);
          }
        }

        expect(calls).toHaveLength(expectedCalls.length);
        store.destroy();
      }),
      { numRuns: 100 },
    );
  });
});
