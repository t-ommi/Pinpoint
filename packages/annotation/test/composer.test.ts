// Composer basics (Req 16.1 to 16.7, 16.9, 16.10, 29.9). Full coverage is task 7.11 and the
// placement property is task 7.10.
import type { Anchor, CreateFeedbackInput, FeedbackDTO } from "@pinpoint/shared";
import { afterEach, describe, expect, it } from "vitest";
import { COMPOSER_MARGIN_PX, createComposer, placeBeside } from "../src/composer";
import type { ApiResult } from "../src/hosts";
import { createUiRoot, type UiRoot } from "../src/ui-root";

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

let ui: UiRoot | null = null;
afterEach(() => {
  ui?.remove();
  ui = null;
  document.body.replaceChildren();
});

function setup(respond?: (input: CreateFeedbackInput) => Promise<ApiResult<FeedbackDTO>>) {
  ui = createUiRoot(document);
  const root = ui;
  const target = document.createElement("button");
  target.textContent = "Buy";
  document.body.appendChild(target);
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
  const form = () => q<HTMLFormElement>('[role="dialog"]');
  const text = () => q<HTMLTextAreaElement>('[name="text"]');
  const category = () => q<HTMLSelectElement>('[name="category"]');
  const priority = () => q<HTMLSelectElement>('[name="priority"]');
  const submit = () => q<HTMLButtonElement>('button[type="submit"]');
  const cancel = () => q<HTMLButtonElement>('button[type="button"]');
  return {
    root,
    target,
    composer,
    calls,
    createdList,
    form,
    text,
    category,
    priority,
    submit,
    cancel,
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("placeBeside", () => {
  const viewport = { width: 1000, height: 800 };
  const size = { width: 300, height: 200 };

  it("prefers the right side with an 8 px gap", () => {
    const pos = placeBeside({ left: 100, top: 100, width: 50, height: 20 }, size, viewport);
    expect(pos).toEqual({ left: 158, top: 100 });
  });

  it("falls back to the left side and clamps into the viewport", () => {
    const pos = placeBeside({ left: 800, top: 700, width: 150, height: 20 }, size, viewport);
    expect(pos.left).toBe(800 - COMPOSER_MARGIN_PX - 300);
    expect(pos.top).toBe(800 - COMPOSER_MARGIN_PX - 200);
  });
});

describe("Composer", () => {
  it("opens as a dialog with fields, default Other, and focus on the Feedback field", () => {
    const t = setup();
    t.composer.open(t.target, anchor("button"));
    expect(t.composer.isOpen).toBe(true);
    expect(t.form().hidden).toBe(false);
    expect([...t.category().options].map((o) => o.value)).toHaveLength(6);
    expect(t.category().value).toBe("Other");
    expect([...t.priority().options].map((o) => o.value)).toEqual([
      "None",
      "Low",
      "Medium",
      "High",
      "Urgent",
    ]);
    expect(t.priority().value).toBe("None");
    expect(t.root.shadow.activeElement).toBe(t.text());
  });

  it("blocks Priority None with an error beside the selector and moves focus to it", async () => {
    const t = setup();
    t.composer.open(t.target, anchor("button"));
    t.text().value = "Title\nBody";
    t.submit().click();
    await flush();
    expect(t.calls).toHaveLength(0);
    expect(t.priority().getAttribute("aria-invalid")).toBe("true");
    expect(t.root.shadow.getElementById("pp-composer-priority-error")!.textContent).toMatch(
      /Choose a Priority/,
    );
    expect(t.root.shadow.activeElement).toBe(t.priority());
    expect(t.text().value).toBe("Title\nBody");
    t.priority().value = "Low";
    t.submit().click();
    await flush();
    expect(t.calls).toHaveLength(1);
    expect(t.priority().hasAttribute("aria-invalid")).toBe(false);
  });

  it("shows an error for blank text, sends nothing and focuses the field", async () => {
    const t = setup();
    t.composer.open(t.target, anchor("button"));
    t.text().value = " \n  ";
    t.submit().click();
    await flush();
    expect(t.calls).toHaveLength(0);
    expect(t.text().getAttribute("aria-invalid")).toBe("true");
    expect(t.root.shadow.getElementById("pp-composer-text-error")!.textContent).toMatch(/5000/);
    expect(t.root.shadow.activeElement).toBe(t.text());
    expect(t.text().value).toBe(" \n  ");
  });

  it("sends one-line Feedback with an empty body", async () => {
    const t = setup();
    t.composer.open(t.target, anchor("button"));
    t.text().value = "  Logo is blurry  ";
    t.priority().value = "Low";
    t.submit().click();
    await flush();
    expect(t.calls.map((c) => [c.title, c.body])).toEqual([["Logo is blurry", ""]]);
  });

  it("cuts a long first line for the title and keeps the full text in the body", async () => {
    const t = setup();
    t.composer.open(t.target, anchor("button"));
    const line = `${"word ".repeat(30)}end`;
    t.text().value = line;
    t.priority().value = "Low";
    t.submit().click();
    await flush();
    expect(t.calls[0]!.title).toMatch(/ word…$/);
    expect(Array.from(t.calls[0]!.title)).toHaveLength(120);
    expect(t.calls[0]!.body).toBe(line);
  });

  it("sends the raw URL and the split text, disables submit until the response, then closes", async () => {
    const pending = deferred<ApiResult<FeedbackDTO>>();
    const t = setup(() => pending.promise);
    t.composer.open(t.target, anchor("button"));
    t.text().value = "  Broken  \n Details ";
    t.category().value = "Bug";
    t.priority().value = "Urgent";
    t.submit().click();
    expect(t.submit().disabled).toBe(true);
    await flush();
    expect(t.calls).toEqual([
      {
        pageUrl: document.location.href,
        title: "Broken",
        body: "Details",
        category: "Bug",
        priority: "Urgent",
        environment: expect.objectContaining({ version: 1 }),
        anchor: anchor("button"),
      },
    ]);
    pending.resolve({ ok: true, data: created(t.calls[0]!) });
    await flush();
    expect(t.composer.isOpen).toBe(false);
    expect(t.createdList.map((f) => f.id)).toEqual(["f1"]);
  });

  it("keeps values and shows the reason when the request fails", async () => {
    const t = setup(() => Promise.resolve({ ok: false, kind: "timeout", message: "timeout" }));
    t.composer.open(t.target, anchor("button"));
    t.text().value = "Title\nBody";
    t.category().value = "Design";
    t.priority().value = "High";
    t.submit().click();
    await flush();
    expect(t.composer.isOpen).toBe(true);
    expect([t.text().value, t.category().value, t.priority().value]).toEqual([
      "Title\nBody",
      "Design",
      "High",
    ]);
    expect(t.submit().disabled).toBe(false);
    expect(t.root.shadow.querySelector('[role="status"]')!.textContent).toMatch(/timed out/);
  });

  it("cancel discards values and returns focus to the selected element", () => {
    const t = setup();
    t.composer.open(t.target, anchor("button"));
    t.text().value = "Draft";
    t.cancel().click();
    expect(t.composer.isOpen).toBe(false);
    expect(t.calls).toHaveLength(0);
    expect(document.activeElement).toBe(t.target);
    t.composer.open(t.target, anchor("button"));
    expect(t.text().value).toBe("");
  });

  it("a new selection keeps the values and submits with the new Anchor", async () => {
    const t = setup();
    const other = document.createElement("a");
    document.body.appendChild(other);
    t.composer.open(t.target, anchor("button"));
    t.text().value = "Title\nBody";
    t.priority().value = "Medium";
    t.composer.open(other, anchor("a"));
    expect(t.composer.target).toBe(other);
    expect(t.text().value).toBe("Title\nBody");
    expect(t.priority().value).toBe("Medium");
    t.submit().click();
    await flush();
    expect(t.calls[0]!.anchor).toEqual(anchor("a"));
  });

  it("traps Tab focus inside the dialog", () => {
    const t = setup();
    t.composer.open(t.target, anchor("button"));
    t.submit().focus();
    t.submit().dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    expect(t.root.shadow.activeElement).toBe(t.text());
    t.text().dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true }),
    );
    expect(t.root.shadow.activeElement).toBe(t.submit());
  });
});
