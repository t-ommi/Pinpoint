// Composer behavior (Req 13.9, 16.3 to 16.7, 16.9, 16.10): fields, focus, the submitted payload,
// success, every ApiResult failure kind, moving to a new selection, and the Anchor generation
// failure path through initAnnotation.
import {
  CATEGORIES,
  PRIORITIES,
  type Anchor,
  type Category,
  type CreateFeedbackInput,
  type FeedbackDTO,
} from "@pinpoint/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initAnnotation, type AnnotationHandle } from "../src";
import { createComposer, DEFAULT_CATEGORY, failureMessage } from "../src/composer";
import type { ApiErrorKind, ApiResult } from "../src/hosts";
import { SELECTION_ERROR_MESSAGE } from "../src/notice";
import { COMPOSER_CLASS, NOTICE_CLASS } from "../src/styles";
import { createUiRoot, type UiRoot } from "../src/ui-root";
import { testHosts } from "./helpers/hosts";

const ACCESSIBILITY = CATEGORIES[3];

const anchor = (selector: string): Anchor => ({
  version: 1,
  tagName: "button",
  selector,
  stableAttributes: {},
  ariaLabel: null,
  textExcerpt: "Buy",
  relativeX: 0.5,
  relativeY: 0.5,
  viewportWidth: 1024,
  viewportHeight: 768,
});

const created = (input: CreateFeedbackInput): FeedbackDTO => ({
  id: "f1",
  projectId: "p",
  pageId: "page",
  canonicalUrl: "http://localhost/",
  authorId: "u",
  authorName: "U",
  title: input.title,
  body: input.body,
  category: input.category,
  status: "Open",
  anchor: input.anchor,
  createdAt: "2026-01-01T00:00:00.000Z",
  resolvedAt: null,
  priority: input.priority,
  environment: input.environment ?? null,
  pinNumber: 1,
  contentVersion: 1,
  editedAt: null,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

function rectOf(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    x: left,
    y: top,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({}),
  } as DOMRect;
}

const flush = () => new Promise((r) => setTimeout(r, 0));

type Respond = (input: CreateFeedbackInput) => Promise<ApiResult<FeedbackDTO>>;

let ui: UiRoot | null = null;
afterEach(() => {
  ui?.remove();
  ui = null;
  document.body.replaceChildren();
});

function setup(respond?: Respond) {
  ui = createUiRoot(document);
  const root = ui;
  const target = document.body.appendChild(document.createElement("button"));
  target.textContent = "Buy";
  const calls: CreateFeedbackInput[] = [];
  const createdList: FeedbackDTO[] = [];
  const composer = createComposer({
    ui: root,
    api: {
      createFeedback: (input) => {
        calls.push(input);
        return respond ? respond(input) : Promise.resolve({ ok: true, data: created(input) });
      },
    },
    onCreated: (f) => createdList.push(f),
  });
  const q = <E extends Element>(sel: string) => root.shadow.querySelector<E>(sel)!;
  const t = {
    root,
    target,
    composer,
    calls,
    createdList,
    form: () => q<HTMLFormElement>('[role="dialog"]'),
    text: () => q<HTMLTextAreaElement>('[name="text"]'),
    category: () => q<HTMLSelectElement>('[name="category"]'),
    priority: () => q<HTMLSelectElement>('[name="priority"]'),
    priorityError: () => root.shadow.getElementById("pp-composer-priority-error")!.textContent,
    submit: () => q<HTMLButtonElement>('button[type="submit"]'),
    cancel: () => q<HTMLButtonElement>('button[type="button"]'),
    status: () => q<HTMLElement>('[role="status"]').textContent,
    error: () => root.shadow.getElementById("pp-composer-text-error")!.textContent,
    fill(text: string, category: Category = "Bug", priority = "High") {
      t.text().value = text;
      t.category().value = category;
      t.priority().value = priority;
    },
    values: () => [t.text().value, t.category().value],
  };
  return t;
}

describe("fields and focus (Req 16.1 to 16.3, 16.7)", () => {
  it("renders labelled Feedback and Category fields with all six Categories and Other selected", () => {
    const t = setup();
    t.composer.open(t.target, anchor("button"));
    expect(t.form().classList.contains(COMPOSER_CLASS)).toBe(true);
    expect(t.text().localName).toBe("textarea");
    expect(t.root.shadow.querySelector('label[for="pp-composer-text"]')!.textContent).toBe(
      "Feedback",
    );
    expect(t.text().getAttribute("aria-describedby")).toBe(
      "pp-composer-text-hint pp-composer-text-error",
    );
    expect(t.root.shadow.getElementById("pp-composer-text-hint")!.textContent).toMatch(
      /first line becomes the title/,
    );
    expect([...t.category().options].map((o) => o.value)).toEqual([...CATEGORIES]);
    expect(t.category().value).toBe(DEFAULT_CATEGORY);
    expect(DEFAULT_CATEGORY).toBe("Other");
    expect([...t.priority().options].map((o) => o.value)).toEqual([...PRIORITIES]);
    expect(t.priority().value).toBe("None");
    expect(t.priority().getAttribute("aria-describedby")).toBe("pp-composer-priority-error");
    for (const id of ["pp-composer-text", "pp-composer-category", "pp-composer-priority"]) {
      expect(t.root.shadow.querySelector(`label[for="${id}"]`)).not.toBeNull();
    }
    expect(t.submit().textContent).toBe("Add feedback");
    expect(t.cancel().textContent).toBe("Cancel");
    expect(t.root.shadow.activeElement).toBe(t.text());
  });

  it("Escape closes without a request, discards values and focuses a non-focusable target", () => {
    const t = setup();
    const div = document.body.appendChild(document.createElement("div"));
    t.composer.open(div, anchor("div"));
    t.fill("Draft\nBody", "Design");
    const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    t.text().dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(t.composer.isOpen).toBe(false);
    expect(t.composer.target).toBeNull();
    expect(t.calls).toHaveLength(0);
    expect(document.activeElement).toBe(div);
    expect(div.getAttribute("tabindex")).toBe("-1");
    div.blur();
    expect(div.hasAttribute("tabindex")).toBe(false);
    t.composer.open(t.target, anchor("button"));
    expect(t.values()).toEqual(["", "Other"]);
    expect(t.priority().value).toBe("None");
  });
});

describe("Priority validation (Req 5.3, 5.4)", () => {
  it("sends nothing for Priority None, names the problem beside the selector and focuses it", async () => {
    const t = setup();
    t.composer.open(t.target, anchor("button"));
    t.fill("Title\nBody", "Design", "None");
    t.submit().click();
    await flush();
    expect(t.calls).toHaveLength(0);
    expect(t.priorityError()).toMatch(/Choose a Priority/);
    expect(t.priority().getAttribute("aria-invalid")).toBe("true");
    expect(t.root.shadow.activeElement).toBe(t.priority());
    expect(t.values()).toEqual(["Title\nBody", "Design"]);
    expect(t.composer.isOpen).toBe(true);
  });

  it("shows both errors for blank text with Priority None and focuses the text field first", async () => {
    const t = setup();
    t.composer.open(t.target, anchor("button"));
    t.submit().click();
    await flush();
    expect(t.calls).toHaveLength(0);
    expect(t.error()).toMatch(/required/);
    expect(t.priorityError()).toMatch(/Choose a Priority/);
    expect(t.root.shadow.activeElement).toBe(t.text());
  });

  it("clears the Priority error once a Priority is chosen", async () => {
    const t = setup();
    t.composer.open(t.target, anchor("button"));
    t.fill("Title", "Bug", "None");
    t.submit().click();
    await flush();
    t.priority().value = "Low";
    t.submit().click();
    await flush();
    expect(t.calls.map((c) => c.priority)).toEqual(["Low"]);
    expect(t.priorityError()).toBe("");
    expect(t.priority().hasAttribute("aria-invalid")).toBe(false);
  });
});

describe("validation (Req 16.9)", () => {
  it("names the limit for blank text and keeps the values", async () => {
    const t = setup();
    t.composer.open(t.target, anchor("button"));
    t.fill(" \n\t ", "Suggestion");
    t.submit().click();
    await flush();
    expect(t.calls).toHaveLength(0);
    expect(t.error()).toMatch(/required \(1 to 5000 characters\)/);
    expect(t.text().getAttribute("aria-invalid")).toBe("true");
    expect(t.root.shadow.activeElement).toBe(t.text());
    expect(t.values()).toEqual([" \n\t ", "Suggestion"]);
  });

  it("accepts a first line over the title limit", async () => {
    const t = setup();
    t.composer.open(t.target, anchor("button"));
    t.fill("x".repeat(121));
    t.submit().click();
    await flush();
    expect(t.error()).toBe("");
    expect(t.calls.map((c) => [c.title, c.body])).toEqual([
      [`${"x".repeat(119)}…`, "x".repeat(121)],
    ]);
  });

  it("clears field errors once the values are valid", async () => {
    const t = setup();
    t.composer.open(t.target, anchor("button"));
    t.fill("y".repeat(5001));
    t.submit().click();
    await flush();
    expect(t.error()).toMatch(/at most 5000 characters \(currently 5001\)/);
    t.text().value = "y".repeat(5000);
    t.submit().click();
    await flush();
    expect(t.calls).toHaveLength(1);
    expect(t.error()).toBe("");
    expect(t.text().hasAttribute("aria-invalid")).toBe(false);
  });
});

describe("payload and success (Req 16.4, 16.5)", () => {
  const original = window.location.href;
  afterEach(() => window.history.replaceState(null, "", original));

  it("sends the raw page URL, the split text, the Category and the Anchor once", async () => {
    window.history.replaceState(null, "", "/Shop/Item/?b=2&a=1&utm_source=mail#reviews");
    const raw = window.location.href;
    const pending = deferred<ApiResult<FeedbackDTO>>();
    const t = setup(() => pending.promise);
    t.composer.open(t.target, anchor("button"));
    t.fill("\n\t Broken button \n\n  Nothing happens  \t", ACCESSIBILITY);
    t.submit().click();
    // A second submit while pending sends nothing (Req 16.4).
    t.form().requestSubmit();
    expect(t.submit().disabled).toBe(true);
    expect(t.status()).toMatch(/Sending/);
    await flush();
    expect(t.calls).toEqual([
      {
        pageUrl: raw,
        title: "Broken button",
        body: "Nothing happens",
        category: ACCESSIBILITY,
        priority: "High",
        environment: expect.objectContaining({ version: 1, viewportWidth: window.innerWidth }),
        anchor: anchor("button"),
      },
    ]);
    expect(raw).toContain("utm_source=mail#reviews");
    pending.resolve({ ok: true, data: created(t.calls[0]!) });
    await flush();
    expect(t.composer.isOpen).toBe(false);
    expect(t.createdList).toEqual([created(t.calls[0]!)]);
    expect(document.activeElement).toBe(t.target);
    t.composer.open(t.target, anchor("button"));
    expect(t.values()).toEqual(["", "Other"]);
    expect(t.submit().disabled).toBe(false);
    expect(t.status()).toBe("");
  });
});

describe("failures (Req 16.6)", () => {
  const cases: { kind: ApiErrorKind; message: string; fields?: string[]; expected: RegExp }[] = [
    { kind: "unauthorized", message: "401", expected: /session has ended/ },
    { kind: "forbidden", message: "403", expected: /do not have permission/ },
    { kind: "not_found", message: "Project not found", expected: /not saved: Project not found/ },
    {
      kind: "validation",
      message: "Invalid fields: title, anchor",
      fields: ["title", "anchor"],
      expected: /not saved: Invalid fields: title, anchor/,
    },
    { kind: "conflict", message: "Already exists", expected: /not saved: Already exists/ },
    { kind: "rate_limited", message: "429", expected: /Too many requests/ },
    { kind: "server", message: "500", expected: /server could not save/ },
    { kind: "network", message: "Failed to fetch", expected: /Network error/ },
    { kind: "timeout", message: "timeout", expected: /timed out/ },
  ];

  it("covers every ApiErrorKind", () => {
    const kinds: Record<ApiErrorKind, true> = {
      unauthorized: true,
      forbidden: true,
      not_found: true,
      validation: true,
      conflict: true,
      rate_limited: true,
      server: true,
      network: true,
      timeout: true,
    };
    expect(cases.map((c) => c.kind).sort()).toEqual(Object.keys(kinds).sort());
  });

  it.each(cases)("$kind keeps the Composer open with values and shows the reason", async (c) => {
    const result: ApiResult<FeedbackDTO> = {
      ok: false,
      kind: c.kind,
      message: c.message,
      ...(c.fields ? { fields: c.fields } : {}),
    };
    const t = setup(() => Promise.resolve(result));
    t.composer.open(t.target, anchor("button"));
    t.fill(" Title \n Body ", "Content");
    t.submit().click();
    expect(t.submit().disabled).toBe(true);
    await flush();
    expect(t.calls).toHaveLength(1);
    expect(t.composer.isOpen).toBe(true);
    expect(t.values()).toEqual([" Title \n Body ", "Content"]);
    expect(t.priority().value).toBe("High");
    expect(t.submit().disabled).toBe(false);
    expect(t.status()).toBe(failureMessage(c.kind, c.message));
    expect(t.status()).toMatch(c.expected);
    expect(t.createdList).toHaveLength(0);
  });

  it("treats a rejected request as a network failure and allows a successful retry", async () => {
    let attempt = 0;
    const t = setup((input) =>
      attempt++ === 0
        ? Promise.reject(new Error("socket closed"))
        : Promise.resolve({ ok: true, data: created(input) }),
    );
    t.composer.open(t.target, anchor("button"));
    t.fill("Title\nBody");
    t.submit().click();
    await flush();
    expect(t.status()).toMatch(/Network error/);
    expect(t.composer.isOpen).toBe(true);
    t.submit().click();
    await flush();
    expect(t.calls).toHaveLength(2);
    expect(t.composer.isOpen).toBe(false);
    expect(t.createdList.map((f) => f.id)).toEqual(["f1"]);
  });

  it("ignores a failure that arrives after the Composer was closed", async () => {
    const pending = deferred<ApiResult<FeedbackDTO>>();
    const t = setup(() => pending.promise);
    t.composer.open(t.target, anchor("button"));
    t.fill("Title\nBody");
    t.submit().click();
    t.composer.close();
    t.composer.open(t.target, anchor("button"));
    pending.resolve({ ok: false, kind: "server", message: "500" });
    await flush();
    expect(t.status()).toBe("");
    expect(t.submit().disabled).toBe(false);
  });
});

describe("moving to a new selection (Req 16.10)", () => {
  it("keeps the values, moves beside the new element, refocuses the Feedback field and uses the new Anchor", async () => {
    const t = setup();
    t.target.getBoundingClientRect = () => rectOf(100, 50, 50, 20);
    const other = document.body.appendChild(document.createElement("a"));
    other.getBoundingClientRect = () => rectOf(400, 300, 20, 10);
    t.composer.open(t.target, anchor("button"));
    expect([t.form().style.left, t.form().style.top]).toEqual(["158px", "50px"]);
    t.fill("Title\nBody", "Design", "Urgent");
    t.category().focus();
    t.composer.open(other, anchor("a"));
    expect(t.root.shadow.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(t.composer.target).toBe(other);
    expect([t.form().style.left, t.form().style.top]).toEqual(["428px", "300px"]);
    expect(t.values()).toEqual(["Title\nBody", "Design"]);
    expect(t.priority().value).toBe("Urgent");
    expect(t.root.shadow.activeElement).toBe(t.text());
    t.submit().click();
    await flush();
    expect(t.calls.map((c) => c.anchor)).toEqual([anchor("a")]);
    expect(document.activeElement).toBe(other);
  });
});

describe("Anchor generation failure through initAnnotation (Req 13.9)", () => {
  const PROJECT_ID = "6f1c1d3e-2a4b-4c5d-8e9f-0a1b2c3d4e5f";
  const originalAttachShadow = Element.prototype.attachShadow;
  let handle: AnnotationHandle;
  let shadow: ShadowRoot;

  beforeEach(() => {
    vi.spyOn(Element.prototype, "attachShadow").mockImplementation(function (
      this: Element,
      init: ShadowRootInit,
    ) {
      shadow = originalAttachShadow.call(this, init);
      return shadow;
    });
    handle = initAnnotation({ projectId: PROJECT_ID, ...testHosts(), document });
  });

  afterEach(() => {
    handle.destroy();
    vi.restoreAllMocks();
  });

  /** An element nested so deep that no selector fits the length limit. */
  function unselectable(): Element {
    let parent: Element = document.body;
    for (let i = 0; i < 120; i++) {
      parent.appendChild(document.createElement("section"));
      parent = parent.appendChild(document.createElement("section"));
    }
    return parent;
  }

  function click(target: Element): boolean {
    const event = new MouseEvent("click", {
      bubbles: true,
      composed: true,
      cancelable: true,
      button: 0,
    });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  }

  const form = () => shadow.querySelector<HTMLFormElement>(`.${COMPOSER_CLASS}`)!;
  const notice = () => shadow.querySelector<HTMLElement>(`.${NOTICE_CLASS}`)!;

  it("closes the open Composer, shows the error notice and keeps Review_Mode on", () => {
    const button = document.body.appendChild(document.createElement("button"));
    const deep = unselectable();
    handle.enable();
    expect(click(button)).toBe(true);
    expect(form().hidden).toBe(false);
    expect(notice().hidden).toBe(true);

    expect(click(deep)).toBe(true);
    expect(form().hidden).toBe(true);
    expect(notice().hidden).toBe(false);
    expect(notice().textContent).toBe(SELECTION_ERROR_MESSAGE);
    expect(notice().getAttribute("data-tone")).toBe("error");

    // Review_Mode stays on: the next selection is intercepted and opens the Composer again.
    expect(click(button)).toBe(true);
    expect(form().hidden).toBe(false);
    expect(notice().hidden).toBe(true);
  });

  it("opens no Composer when the first selection cannot be anchored", () => {
    handle.enable();
    expect(click(unselectable())).toBe(true);
    expect(form().hidden).toBe(true);
    expect(notice().textContent).toBe(SELECTION_ERROR_MESSAGE);
  });
});
