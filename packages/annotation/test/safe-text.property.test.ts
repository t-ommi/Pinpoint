// Feature: pinpoint-mvp, Property 47: User strings render as literal text
// **Validates: Requirements 19.8, 31.6**
//
// For any string, including HTML, script and attribute-injection markup, entities, newlines and
// Unicode, `el()`, the Pin labels and the In_Page_Panel list and thread show the string as its
// characters: text content (or the `aria-label` value) equals the string, the element and
// attribute structure is the same as for a plain string, and no payload script runs.
import { STATUSES, type Anchor, type FeedbackDTO, type ReplyDTO } from "@pinpoint/shared";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { el } from "../src/dom";
import type { ApiClient, ApiResult, ThreadDTO } from "../src/hosts";
import { createInPagePanel, mountInPagePanel } from "../src/in-page-panel";
import { createPinRenderer } from "../src/pin-renderer";
import {
  PANEL_ITEM_CLASS,
  PANEL_META_CLASS,
  PANEL_TEXT_CLASS,
  PANEL_TOGGLE_CLASS,
  PIN_CLASS,
} from "../src/styles";
import { createUiRoot, type UiRoot } from "../src/ui-root";
import { testApi } from "./helpers/hosts";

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
function structure(root: ParentNode): string[] {
  return [...root.querySelectorAll("*")].map(
    (node) => `${node.tagName}[${node.getAttributeNames().sort().join(",")}]`,
  );
}

function expectNoScriptRan(root: ParentNode): void {
  expect((globalThis as Record<string, unknown>)[FLAG]).toBeUndefined();
  for (const scope of [document, root]) {
    expect(scope.querySelectorAll("script, img, svg, iframe, a, b, i")).toHaveLength(0);
    for (const node of scope.querySelectorAll("*")) {
      for (const name of node.getAttributeNames()) expect(name).not.toMatch(/^on/i);
    }
  }
}

const anchor: Anchor = {
  version: 1,
  tagName: "button",
  selector: "#target",
  stableAttributes: { id: "target" },
  ariaLabel: null,
  textExcerpt: null,
  relativeX: 0.5,
  relativeY: 0.5,
  viewportWidth: 1280,
  viewportHeight: 800,
};

type Strings = { title: string; body: string; author: string; replyAuthor: string; reply: string };
const strings = fc.record({
  title: userString,
  body: userString,
  author: userString,
  replyAuthor: userString,
  reply: userString,
});
const PLAIN: Strings = { title: "a", body: "a", author: "a", replyAuthor: "a", reply: "a" };

function feedbackDto(s: Strings, status: FeedbackDTO["status"] = "Open"): FeedbackDTO {
  return {
    id: "f1",
    projectId: "p",
    pageId: "page",
    canonicalUrl: "https://example.test/",
    authorId: "u1",
    authorName: s.author,
    title: s.title,
    body: s.body,
    category: "Bug",
    status,
    anchor,
    createdAt: "2026-01-01T10:00:00.000Z",
    resolvedAt: null,
    priority: "None",
    environment: null,
    pinNumber: 1,
    contentVersion: 1,
    editedAt: null,
  };
}

function replyDto(s: Strings): ReplyDTO {
  return {
    id: "r1",
    feedbackId: "f1",
    authorId: "u2",
    authorName: s.replyAuthor,
    body: s.reply,
    createdAt: "2026-01-02T10:00:00.000Z",
    contentVersion: 1,
    editedAt: null,
  };
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

let ui: UiRoot | null = null;

beforeEach(() => {
  delete (globalThis as Record<string, unknown>)[FLAG];
  document.body.replaceChildren();
});
afterEach(() => {
  ui?.remove();
  ui = null;
  document.body.replaceChildren();
});

/** Mounts an In_Page_Panel listing one Feedback, opens its thread and returns the UiRoot. */
async function renderPanelThread(s: Strings): Promise<{ ui: UiRoot; listStructure: string[] }> {
  // `remove` on the returned UiRoot also unmounts the panel (stops its poll timer).
  const root = createUiRoot(document);
  const fb = feedbackDto(s);
  const api: Pick<ApiClient, "getThread" | "createReply" | "setStatus" | "getMyRole"> = {
    getThread: (): Promise<ApiResult<ThreadDTO>> =>
      Promise.resolve({ ok: true, data: { feedback: fb, replies: [replyDto(s)] } }),
    createReply: () => Promise.reject(new Error("unused")),
    setStatus: () => Promise.reject(new Error("unused")),
    getMyRole: () => Promise.resolve({ ok: true, data: { role: "Member", userId: "u-test" } }),
  };
  const panel = createInPagePanel({ api: { ...testApi(), ...api } });
  const unmount = mountInPagePanel(panel, {
    ui: root,
    loadState: () => ({ kind: "loaded" }),
    retryList: () => {},
    refreshList: () => {},
    onFeedbackUpdated: () => {},
  });
  panel.showFeedbackList([{ feedback: fb, pinNumber: 1, located: true }]);
  root.shadow.querySelector<HTMLButtonElement>(`.${PANEL_TOGGLE_CLASS}`)!.click();
  await flush();
  const item = root.shadow.querySelector(`.${PANEL_ITEM_CLASS}`)!;
  expect(item.querySelector("strong")!.textContent).toBe(s.title);
  const listStructure = structure(root.shadow);
  panel.openThread(fb.id);
  await flush();
  const remove = () => {
    unmount?.();
    root.remove();
  };
  return { ui: { ...root, remove }, listStructure };
}

describe("Property 47: User strings render as literal text", () => {
  it("el() sets any string as the text of the element and creates no element from it", () => {
    fc.assert(
      fc.property(userString, fc.constantFrom("p", "span", "strong", "h2", "li"), (text, tag) => {
        const node = el(document, tag, { text });
        expect(node.textContent).toBe(text);
        expect(node.children).toHaveLength(0);
        expect(node.getAttributeNames()).toEqual([]);
        expectNoScriptRan(node);
      }),
      RUNS,
    );
  });

  it("Pin labels carry the title only as an aria-label value", () => {
    ui = createUiRoot(document);
    const target = document.body.appendChild(document.createElement("button"));
    target.id = "target";
    const renderer = createPinRenderer({ ui, panel: { openThread: () => {} } });
    try {
      fc.assert(
        fc.property(
          userString,
          fc.integer({ min: 1, max: 999 }),
          fc.constantFrom(...STATUSES),
          (title, pinNumber, status) => {
            const fb = feedbackDto({ ...PLAIN, title }, status);
            renderer.render([{ feedback: fb, anchor, pinNumber, target }]);
            const pins = ui!.shadow.querySelectorAll<HTMLButtonElement>(`.${PIN_CLASS}`);
            expect(pins).toHaveLength(1);
            const pin = pins[0]!;
            expect(pin.getAttribute("aria-label")).toBe(
              `Pin ${pinNumber}: ${title}, ${status}, Priority None`,
            );
            // The visible text is only the number and, for Resolved, the check glyph.
            const spans = [...pin.children];
            expect(spans.every((c) => c.tagName === "SPAN" && c.children.length === 0)).toBe(true);
            expect(spans[0]!.textContent).toBe(String(pinNumber));
            expectNoScriptRan(ui!.shadow);
          },
        ),
        RUNS,
      );
    } finally {
      renderer.destroy();
    }
  });

  it("the In_Page_Panel list and thread show titles, bodies, author names and Replies as literal text", async () => {
    const baseline = await renderPanelThread(PLAIN);
    const expectedList = baseline.listStructure;
    const expectedThread = structure(baseline.ui.shadow);
    baseline.ui.remove();
    await fc.assert(
      fc.asyncProperty(strings, async (s) => {
        const { ui: root, listStructure } = await renderPanelThread(s);
        ui = root;
        try {
          expect(listStructure).toEqual(expectedList);
          expect(structure(root.shadow)).toEqual(expectedThread);
          const shadow = root.shadow;
          expect(shadow.querySelector("#pp-panel-thread-title")!.textContent).toBe(s.title);
          const [body, replyBody] = [...shadow.querySelectorAll(`p.${PANEL_TEXT_CLASS}`)];
          expect(body!.textContent).toBe(s.body);
          expect(replyBody!.textContent).toBe(s.reply);
          const [meta, replyMeta] = [...shadow.querySelectorAll(`p.${PANEL_META_CLASS}`)].filter(
            (p) => p.querySelector("time") !== null,
          );
          expect(meta!.firstChild!.nodeType).toBe(Node.TEXT_NODE);
          expect(meta!.firstChild!.textContent).toBe(`${s.author} · `);
          expect(replyMeta!.closest("[data-reply-id]")).not.toBeNull();
          expect(replyMeta!.firstChild!.textContent).toBe(`${s.replyAuthor} · `);
          expectNoScriptRan(shadow);
        } finally {
          root.remove();
          ui = null;
        }
      }),
      RUNS,
    );
  });
});
