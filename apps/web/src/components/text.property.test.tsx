// @vitest-environment jsdom
// Feature: pinpoint-mvp, Property 47: User strings render as literal text
// **Validates: Requirements 19.8, 31.6**
//
// For any string, including HTML, script and attribute-injection markup, entities, newlines and
// Unicode, <Text>, the thread view and a feedback list item show the string as its characters:
// the element's text content equals the string, the rendered element and attribute structure is
// the same as for a plain string, and no payload script runs.
import type { FeedbackDTO, ReplyDTO } from "@pinpoint/shared";
import { cleanup, render } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FeedbackBrowser } from "@/components/feedback/feedback-browser";
import { ThreadView } from "@/components/feedback/thread-view";
import { LiveRegionProvider } from "@/components/ui-state";
import { MULTILINE_CLASS, TEXT_TAGS, Text } from "./text";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/projects/p/feedback",
}));

const RUNS = { numRuns: 100 };
/** Set by every script payload; it must stay unset. */
const FLAG = "__pinpointXss";

const PAYLOADS = [
  `<img src=x onerror="globalThis.${FLAG}=true">`,
  `<script>globalThis.${FLAG}=true</script>`,
  `<svg onload="globalThis.${FLAG}=true"></svg>`,
  `<iframe srcdoc="<script>parent.${FLAG}=true</script>"></iframe>`,
  `"><img src=x onerror=globalThis.${FLAG}=true>`,
  `' onmouseover='globalThis.${FLAG}=true' x='`,
  `" autofocus onfocus="globalThis.${FLAG}=true`,
  `<a href="javascript:globalThis.${FLAG}=true">x</a>`,
  `<b>bold</b><i>it</i>`,
  `<!-- comment --><![CDATA[x]]>`,
  `</textarea></p></li></ul><div>`,
  `{{constructor.constructor('globalThis.${FLAG}=true')()}}`,
  "&lt;script&gt;",
  "&amp;&quot;&#39;&#x3C;&nbsp;",
  "\n",
  "\r\n",
  "\t  ",
  "\u202e\u200b\u00a0",
  "😀👩‍💻",
  "日本語",
];

/** Strings built from injection payloads, entities, whitespace and arbitrary Unicode. */
const userString = fc
  .array(fc.oneof(fc.constantFrom(...PAYLOADS), fc.string({ unit: "grapheme", maxLength: 12 })), {
    maxLength: 6,
  })
  .map((parts) => parts.join(""));

/** Tag and attribute names of every element under `root`, in document order. */
function structure(root: Element): string[] {
  return [...root.querySelectorAll("*")].map(
    (node) =>
      `${node.tagName}[${node
        .getAttributeNames()
        .filter((name) => name !== "value")
        .sort()
        .join(",")}]`,
  );
}

/** No element anywhere in the document carries an event handler attribute. */
function expectNoHandlerAttributes(): void {
  for (const node of document.querySelectorAll("*")) {
    for (const name of node.getAttributeNames()) expect(name).not.toMatch(/^on/i);
  }
}

function expectNoScriptRan(): void {
  expect((globalThis as Record<string, unknown>)[FLAG]).toBeUndefined();
  // Lucide icons (class "lucide") are the app's own markup; the injected <svg> has no class.
  expect(document.querySelectorAll("script, img, svg:not(.lucide), iframe")).toHaveLength(0);
  expectNoHandlerAttributes();
}

const PID = "11111111-1111-4111-8111-111111111111";
const FID = "22222222-2222-4222-8222-222222222222";

type Strings = { title: string; body: string; author: string; replyAuthor: string; reply: string };

function feedbackDto(s: Strings): FeedbackDTO {
  return {
    id: FID,
    projectId: PID,
    pageId: "33333333-3333-4333-8333-333333333333",
    canonicalUrl: "https://site.test/pricing",
    authorId: "44444444-4444-4444-8444-444444444444",
    authorName: s.author,
    title: s.title,
    body: s.body,
    category: "Bug",
    status: "Open",
    anchor: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    resolvedAt: null,
    priority: "None",
    environment: null,
    pinNumber: 1,
    contentVersion: 1,
    editedAt: null,
    replyCount: 1,
  };
}

function replyDto(s: Strings): ReplyDTO {
  return {
    id: "55555555-5555-4555-8555-555555555555",
    feedbackId: FID,
    authorId: "44444444-4444-4444-8444-444444444444",
    authorName: s.replyAuthor,
    body: s.reply,
    createdAt: "2026-01-02T00:00:00.000Z",
    contentVersion: 1,
    editedAt: null,
  };
}

const strings = fc.record({
  title: userString,
  body: userString,
  author: userString,
  replyAuthor: userString,
  reply: userString,
});
const PLAIN: Strings = { title: "a", body: "a", author: "a", replyAuthor: "a", reply: "a" };

function renderThread(s: Strings) {
  return render(
    <LiveRegionProvider>
      <ThreadView
        projectId={PID}
        role="Member"
        initialFeedback={feedbackDto(s)}
        initialReplies={[replyDto(s)]}
      />
    </LiveRegionProvider>,
  );
}

function renderList(s: Strings) {
  return render(
    <LiveRegionProvider>
      <FeedbackBrowser
        projectId={PID}
        role="Member"
        filters={{}}
        initial={{ items: [feedbackDto(s)] }}
        authors={[]}
        pages={[]}
      />
    </LiveRegionProvider>,
  );
}

beforeEach(() => {
  delete (globalThis as Record<string, unknown>)[FLAG];
  vi.stubGlobal("fetch", vi.fn());
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Property 47: User strings render as literal text", () => {
  it("<Text> renders any string as a single text node in its element", () => {
    fc.assert(
      fc.property(
        userString,
        fc.constantFrom(...TEXT_TAGS),
        fc.boolean(),
        (value, tag, multiline) => {
          const { container, unmount } = render(
            <Text as={tag} value={value} multiline={multiline} />,
          );
          try {
            expect(container.children).toHaveLength(1);
            const node = container.firstElementChild!;
            expect(node.tagName).toBe(tag.toUpperCase());
            expect(node.textContent).toBe(value);
            expect(node.children).toHaveLength(0);
            expect([...node.childNodes].every((n) => n.nodeType === Node.TEXT_NODE)).toBe(true);
            expect(node.getAttributeNames()).toEqual(multiline ? ["class"] : []);
            if (multiline) expect(node.className).toBe(MULTILINE_CLASS);
            expectNoScriptRan();
          } finally {
            unmount();
          }
        },
      ),
      RUNS,
    );
  });

  it("the thread view shows titles, bodies, author names and Replies as literal text", () => {
    const baseline = renderThread(PLAIN);
    const expected = structure(baseline.container);
    baseline.unmount();
    fc.assert(
      fc.property(strings, (s) => {
        const { container, unmount } = renderThread(s);
        try {
          expect(structure(container)).toEqual(expected);
          expect(container.querySelector("article h1")!.textContent).toBe(s.title);
          const author = container.querySelector("header [data-category]")!.nextElementSibling!;
          expect(author.textContent).toBe(s.author);
          expect(container.querySelector(`article > p.whitespace-pre-wrap`)!.textContent).toBe(
            s.body,
          );
          const li = container.querySelector("ol > li")!;
          expect(li.querySelector(":scope > div > span")!.textContent).toBe(s.replyAuthor);
          expect(li.querySelector(":scope > p")!.textContent).toBe(s.reply);
          expectNoScriptRan();
        } finally {
          unmount();
        }
      }),
      RUNS,
    );
  });

  it("a feedback list item shows the title and author name as literal text", () => {
    const baseline = renderList(PLAIN);
    const expected = structure(baseline.container);
    baseline.unmount();
    fc.assert(
      fc.property(strings, (s) => {
        const { container, unmount } = renderList(s);
        try {
          expect(structure(container)).toEqual(expected);
          const item = container.querySelector("ul > li")!;
          expect(item.querySelector("a > span")!.textContent).toBe(s.title);
          const author = item.querySelector("[data-priority]")!.nextElementSibling!;
          expect(author.textContent).toBe(s.author);
          expectNoScriptRan();
        } finally {
          unmount();
        }
      }),
      RUNS,
    );
  });
});
