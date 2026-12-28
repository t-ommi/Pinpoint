// Keyboard accessibility of the shadow root UI (Req 29.4, 29.5). Every focusable control in the
// Composer, the Pins and the In_Page_Panel matches a :focus-visible rule that draws a 2 px
// outline in the focus token color, and every control has an accessible name.
import { STATUSES, tokens, type Anchor, type FeedbackDTO } from "@pinpoint/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInPagePanel, initAnnotation, type AnnotationHandle } from "../src";
import { createComposer } from "../src/composer";
import type { ApiClient } from "../src/hosts";
import { BASE_STYLES, PANEL_ITEM_CLASS, PANEL_TOGGLE_CLASS, PIN_CLASS } from "../src/styles";
import { createUiRoot, type UiRoot } from "../src/ui-root";
import { memoryStorage, testApi, testAuth } from "./helpers/hosts";

const FOCUS_OUTLINE = "outline: var(--pp-focus-ring-width) solid var(--pp-color-focus);";
const FOCUS_OFFSET = "outline-offset: var(--pp-focus-ring-offset);";
const FOCUSABLE = "button, input, select, textarea, a[href], [tabindex]:not([tabindex='-1'])";

/** The :focus-visible rules of a stylesheet, each with the selectors of the elements it styles. */
function focusRules(css: string): { selectors: string[]; body: string }[] {
  return [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)]
    .filter((m) => m[1]!.includes(":focus-visible"))
    .map((m) => ({
      // `.a :focus-visible` styles any focused descendant of `.a`; `.a:focus-visible` styles `.a`.
      selectors: m[1]!.split(",").map((s) =>
        s
          .trim()
          .replace(/\s:focus-visible$/, " *")
          .replace(/:focus-visible/g, ""),
      ),
      body: m[2]!,
    }));
}

/** Accessible name from aria-label, aria-labelledby, a `<label for>` or the text content. */
function accessibleName(node: HTMLElement, root: ParentNode): string {
  const label = node.getAttribute("aria-label");
  if (label) return label.trim();
  const labelledBy = node.getAttribute("aria-labelledby");
  if (labelledBy) {
    return labelledBy
      .split(/\s+/)
      .map((id) => root.querySelector(`#${id}`)?.textContent ?? "")
      .join(" ")
      .trim();
  }
  if (node.id) {
    const forLabel = root.querySelector(`label[for="${node.id}"]`);
    if (forLabel) return (forLabel.textContent ?? "").trim();
  }
  if (node instanceof HTMLButtonElement || node instanceof HTMLAnchorElement) {
    return (node.textContent ?? "").trim();
  }
  return "";
}

function checkControls(root: ShadowRoot) {
  const rules = focusRules(BASE_STYLES);
  const controls = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)];
  expect(controls.length).toBeGreaterThan(0);
  for (const control of controls) {
    const covering = rules.filter((r) => r.selectors.some((s) => control.matches(s)));
    expect(covering, control.outerHTML).not.toEqual([]);
    expect(accessibleName(control, root), control.outerHTML).not.toBe("");
  }
}

describe("focus ring rules", () => {
  it("draws every :focus-visible outline with the 2 px focus ring tokens", () => {
    expect(tokens.focusRing.width).toBe("2px");
    const rules = focusRules(BASE_STYLES);
    expect(rules.length).toBeGreaterThan(0);
    for (const rule of rules) {
      expect(rule.body).toContain(FOCUS_OUTLINE);
      expect(rule.body).toContain(FOCUS_OFFSET);
    }
  });
});

const PROJECT_ID = "6f1c1d3e-2a4b-4c5d-8e9f-0a1b2c3d4e5f";
const PAGE_URL = "https://example.test/";

function anchorFor(id: string): Anchor {
  return {
    version: 1,
    tagName: "button",
    selector: `#${id}`,
    stableAttributes: { id },
    ariaLabel: null,
    textExcerpt: null,
    relativeX: 0.5,
    relativeY: 0.5,
    viewportWidth: 1280,
    viewportHeight: 800,
  };
}

function feedback(id: string): FeedbackDTO {
  return {
    id,
    projectId: PROJECT_ID,
    pageId: "page",
    canonicalUrl: PAGE_URL,
    authorId: "u1",
    authorName: "Ada",
    title: `Title ${id}`,
    body: `Body ${id}`,
    category: "Bug",
    status: STATUSES[0],
    anchor: anchorFor(id),
    createdAt: "2026-01-01T10:00:00.000Z",
    resolvedAt: null,
    priority: "None",
    environment: null,
    pinNumber: 1,
    contentVersion: 1,
    editedAt: null,
  };
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe("controls in the shadow root", () => {
  const originalAttachShadow = Element.prototype.attachShadow;
  let shadow: ShadowRoot;
  let handle: AnnotationHandle | null = null;
  let ui: UiRoot | null = null;

  beforeEach(() => {
    document.body.replaceChildren();
    vi.spyOn(Element.prototype, "attachShadow").mockImplementation(function (
      this: Element,
      init: ShadowRootInit,
    ) {
      shadow = originalAttachShadow.call(this, init);
      return shadow;
    });
  });
  afterEach(() => {
    handle?.destroy();
    handle = null;
    ui?.remove();
    ui = null;
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it("gives the Composer controls a focus ring and a name", () => {
    ui = createUiRoot(document);
    const target = document.createElement("button");
    target.textContent = "Buy";
    document.body.appendChild(target);
    const composer = createComposer({
      ui,
      api: { createFeedback: () => new Promise(() => {}) },
      onCreated: () => {},
    });
    composer.open(target, anchorFor("buy"));
    checkControls(ui.shadow);
  });

  it("gives the Pins and In_Page_Panel controls a focus ring and a name", async () => {
    const target = document.createElement("button");
    target.id = "a";
    document.body.appendChild(target);
    const items = [feedback("a")];
    const api: ApiClient = {
      ...testApi(),
      listPageFeedback: () => Promise.resolve({ ok: true, data: items }),
      createFeedback: () => new Promise(() => {}),
      reattach: () => new Promise(() => {}),
      getThread: (id) =>
        Promise.resolve({
          ok: true,
          data: { feedback: items.find((f) => f.id === id) ?? feedback(id), replies: [] },
        }),
      createReply: () => new Promise(() => {}),
      setStatus: () => new Promise(() => {}),
      getMyRole: () => Promise.resolve({ ok: true, data: { role: "Member", userId: "u-test" } }),
    };
    handle = initAnnotation({
      projectId: PROJECT_ID,
      auth: testAuth(),
      api,
      storage: memoryStorage(),
      panel: createInPagePanel({ api }),
      document,
    });
    handle.setPageUrl(PAGE_URL);
    await flush();
    shadow.querySelector<HTMLButtonElement>(`.${PANEL_TOGGLE_CLASS}`)!.click();
    await flush();
    expect(shadow.querySelector(`.${PIN_CLASS}`)).not.toBeNull();
    checkControls(shadow);
    shadow.querySelector<HTMLButtonElement>(`.${PANEL_ITEM_CLASS}`)!.click();
    await flush();
    checkControls(shadow);
  });
});
