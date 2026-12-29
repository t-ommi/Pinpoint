// annotation-tools task 9.4: the ConflictDialog (Req 20.9 to 20.12; design "MarkupEditFlow and
// ConflictDialog"). The requests are what the reattach flow and the MarkupEditFlow pass to
// `show`; they are recorded here. jsdom has no layout, so element boxes are supplied by the test.
import type { Anchor, AreaV1, FeedbackDTO } from "@pinpoint/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isUnlocated, resolveAnchor } from "../src/anchor-resolver";
import { CONFLICT_TEXT, createConflictDialog, type ConflictDialog } from "../src/conflict";
import type { MarkupPatch } from "../src/hosts";
import type { MarkupConflictRequest } from "../src/reattach";
import { createUiRoot, type UiRoot } from "../src/ui-root";

const AREA: AreaV1 = {
  version: 1,
  box: [0.1, 0.2, 0.7, 0.4],
  shape: [[0.1, 0.2, 0.6, 0.2, 0.6, 0.5, 0.1, 0.5]],
  arrows: [[0.2, 0.6, 0.8, 0.6]],
};

function anchorFor(id: string): Anchor {
  return {
    version: 1,
    tagName: "div",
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

function current(markupVersion: number, extra: Partial<FeedbackDTO> = {}): FeedbackDTO {
  return {
    id: "f",
    projectId: "p",
    pageId: "page",
    canonicalUrl: "https://example.test/",
    authorId: "u",
    authorName: "U",
    title: "Title",
    body: "Body",
    category: "Other",
    status: "Open",
    anchor: anchorFor("card"),
    createdAt: "2026-01-01T00:00:00.000Z",
    resolvedAt: null,
    priority: "None",
    environment: null,
    pinNumber: 1,
    contentVersion: 1,
    editedAt: null,
    area: AREA,
    group: { version: 1, items: [{ anchor: anchorFor("b"), area: null }] },
    markupVersion,
    markupEditedAt: null,
    canEditMarkup: true,
    ...extra,
  };
}

const PATCH: MarkupPatch = {
  anchor: anchorFor("card"),
  area: null,
  group: null,
  expectedMarkupVersion: 3,
};

type Box = { left: number; top: number; width: number; height: number };
function place(node: Element, b: Box): void {
  node.getBoundingClientRect = () =>
    ({
      ...b,
      x: b.left,
      y: b.top,
      right: b.left + b.width,
      bottom: b.top + b.height,
      toJSON: () => b,
    }) as DOMRect;
}

let ui: UiRoot;
let dialog: ConflictDialog;
let announced: string[];
let calls: string[];

/** A request as the flows build it: records each choice, and only the first one counts. */
function request(feedback: FeedbackDTO, tag = "r"): MarkupConflictRequest {
  let settled = false;
  return {
    feedbackId: feedback.id,
    current: feedback,
    patch: PATCH,
    keepMine() {
      if (settled) return;
      settled = true;
      calls.push(`${tag}:keepMine:${feedback.markupVersion}`);
    },
    useTheirs() {
      if (settled) return;
      settled = true;
      calls.push(`${tag}:useTheirs`);
    },
  };
}

const button = (label: string) =>
  [...dialog.element.querySelectorAll("button")].find((b) => b.textContent === label)!;
const key = (k: string, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init });
  (ui.shadow.activeElement ?? dialog.element).dispatchEvent(event);
  return event;
};

beforeEach(() => {
  document.body.innerHTML =
    '<button id="opener">Save</button><div id="card"></div><div id="b"></div>';
  place(document.getElementById("card")!, { left: 50, top: 150, width: 300, height: 200 });
  place(document.getElementById("b")!, { left: 400, top: 150, width: 80, height: 30 });
  ui = createUiRoot(document);
  announced = [];
  calls = [];
  dialog = createConflictDialog({
    ui,
    resolve: (anchor) => {
      const found = resolveAnchor(anchor, document);
      return isUnlocated(found) ? null : found;
    },
    announce: (text) => announced.push(text),
  });
});

afterEach(() => {
  dialog.destroy();
  ui.remove();
  document.body.innerHTML = "";
});

describe("ConflictDialog", () => {
  it("shows an alertdialog, focuses it, announces the conflict and draws the ghost", () => {
    document.getElementById("opener")!.focus();
    expect(dialog.isShown).toBe(false);
    expect(dialog.element.hidden).toBe(true);

    dialog.show(request(current(4)));

    expect(dialog.isShown).toBe(true);
    expect(dialog.element.getAttribute("role")).toBe("alertdialog");
    expect(dialog.element.hidden).toBe(false);
    expect(dialog.element.textContent).toContain(CONFLICT_TEXT.heading);
    expect(ui.shadow.activeElement).toBe(dialog.element);
    expect(announced).toEqual([CONFLICT_TEXT.announcement]);
    // One ghost item per located stored item: the Area on #card and the element #b (Req 20.9).
    const items = dialog.ghost.querySelectorAll("g");
    expect(items).toHaveLength(2);
    expect(dialog.ghost.hasAttribute("hidden")).toBe(false);
    expect(calls).toEqual([]);
  });

  it('"Use theirs" runs useTheirs once, closes and returns focus', () => {
    const opener = document.getElementById("opener")!;
    opener.focus();
    dialog.show(request(current(4)));

    button(CONFLICT_TEXT.useTheirs).click();
    button(CONFLICT_TEXT.useTheirs).click();

    expect(calls).toEqual(["r:useTheirs"]);
    expect(dialog.isShown).toBe(false);
    expect(dialog.element.hidden).toBe(true);
    expect(dialog.ghost.querySelectorAll("g")).toHaveLength(0);
    expect(document.activeElement).toBe(opener);
  });

  it('"Keep mine" runs keepMine; a second conflict shows the newer current; no automatic retry', () => {
    const first = request(current(4), "first");
    dialog.show(first);
    button(CONFLICT_TEXT.keepMine).click();
    expect(calls).toEqual(["first:keepMine:4"]);
    expect(dialog.isShown).toBe(false);

    // The resend conflicted again: the flow calls show with the newer current (Req 20.11).
    const second = request(current(5, { group: null }), "second");
    dialog.show(second);
    expect(dialog.isShown).toBe(true);
    expect(dialog.request).toBe(second);
    expect(dialog.ghost.querySelectorAll("g")).toHaveLength(1);
    expect(announced).toHaveLength(2);
    // Nothing is sent until the reviewer chooses.
    expect(calls).toEqual(["first:keepMine:4"]);

    button(CONFLICT_TEXT.keepMine).click();
    expect(calls).toEqual(["first:keepMine:4", "second:keepMine:5"]);
  });

  it("a newer show replaces the older request without running it", () => {
    dialog.show(request(current(4), "old"));
    dialog.show(request(current(6), "new"));
    button(CONFLICT_TEXT.useTheirs).click();
    expect(calls).toEqual(["new:useTheirs"]);
  });

  it("traps Tab inside the dialog, and Escape keeps it shown and focuses it", () => {
    dialog.show(request(current(4)));
    const useTheirs = button(CONFLICT_TEXT.useTheirs);
    const keepMine = button(CONFLICT_TEXT.keepMine);

    expect(key("Tab").defaultPrevented).toBe(true);
    expect(ui.shadow.activeElement).toBe(useTheirs);
    expect(key("Tab").defaultPrevented).toBe(false); // the browser moves to Keep mine
    keepMine.focus();
    expect(key("Tab").defaultPrevented).toBe(true);
    expect(ui.shadow.activeElement).toBe(useTheirs);
    expect(key("Tab", { shiftKey: true }).defaultPrevented).toBe(true);
    expect(ui.shadow.activeElement).toBe(keepMine);

    const escape = key("Escape");
    expect(escape.defaultPrevented).toBe(true);
    expect(dialog.isShown).toBe(true);
    expect(ui.shadow.activeElement).toBe(dialog.element);

    // ToolController Escape order step 1 goes through ConflictPort.focus.
    useTheirs.focus();
    dialog.focus();
    expect(ui.shadow.activeElement).toBe(dialog.element);
    expect(calls).toEqual([]);
  });

  it("hide closes without a choice and destroy removes everything", () => {
    dialog.show(request(current(4)));
    dialog.hide();
    expect(dialog.isShown).toBe(false);
    expect(calls).toEqual([]);

    dialog.destroy();
    expect(dialog.element.isConnected).toBe(false);
    expect(dialog.ghost.isConnected).toBe(false);
    dialog.show(request(current(4)));
    expect(dialog.isShown).toBe(false);
  });
});
