// annotation-tools task 5.5: the ToolController with a real ReviewModeController, MarkupDraft
// and Composer (Req 1.1 to 1.8, 2.4, 2.10, 13.3, 15.5, 15.10, 16.1).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createComposer, type Composer } from "../src/composer";
import { createMarkupDraft, FLOW, type MarkupDraft } from "../src/paint/markup-draft";
import { createReviewModeController, type ReviewModeController } from "../src/review-mode";
import {
  createToolController,
  escapeStep,
  offeredTools,
  shortcutAction,
  type ConflictPort,
  type EditPort,
  type GroupPort,
  type LayerPort,
  type SurfacePort,
  type ToolController,
  type ToolControllerOptions,
} from "../src/tools/tool-controller";
import { createUiRoot, type UiRoot } from "../src/ui-root";

let ui: UiRoot;
let draft: MarkupDraft;
let composer: Composer;
let reviewMode: ReviewModeController;
let tools: ToolController;
let surface: SurfacePort & { calls: string[] };
let layer: LayerPort & { calls: string[] };
let host: HTMLElement;

function setup(extra: Partial<ToolControllerOptions> = {}): void {
  tools = createToolController({
    ui,
    draft,
    surface,
    layer,
    isComposerOpen: () => composer.isOpen,
    ...extra,
  });
  reviewMode = createReviewModeController({
    ui,
    hooks: {
      onKeydown: (event) => tools.onKeydown(event),
      onEscape: () => tools.onEscape(),
      isComposerOpen: () => composer.isOpen,
      closeComposer: () => composer.close(),
    },
    onChange: (state) => tools.setMode(state),
  });
}

function key(target: EventTarget, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    composed: true,
    cancelable: true,
    ...init,
  });
  target.dispatchEvent(event);
  return event;
}

const escape = () => key(document.body, { key: "Escape" });

function addStroke(): void {
  expect(draft.addStroke({ host, points: [0, 0, 40, 40], brush: 24, layers: [FLOW] })).toBe(
    "added",
  );
}

function addArrow(): void {
  expect(draft.addArrow({ host, sx: 0, sy: 0, ex: 50, ey: 0, layers: [FLOW] }).kind).toBe("added");
}

function button(name: string): HTMLButtonElement {
  const found = [...tools.switcher.element.querySelectorAll("button")].find(
    (b) => b.textContent === name && !b.hidden,
  );
  if (found === undefined) throw new Error(`no visible button "${name}"`);
  return found;
}

beforeEach(() => {
  ui = createUiRoot(document);
  host = document.createElement("div");
  document.body.appendChild(host);
  draft = createMarkupDraft((el) => el.getBoundingClientRect());
  composer = createComposer({
    ui,
    api: { createFeedback: () => new Promise(() => {}) },
    onCreated: () => {},
  });
  surface = {
    calls: [],
    mount(tool) {
      this.calls.push(`mount:${tool}`);
    },
    unmount() {
      this.calls.push("unmount");
    },
  };
  layer = {
    calls: [],
    redraw() {
      this.calls.push("redraw");
    },
    clear() {
      this.calls.push("clear");
    },
  };
});

afterEach(() => {
  reviewMode?.destroy();
  tools?.destroy();
  composer.destroy();
  ui.remove();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("enable and tool switching", () => {
  it("activates the Element_Tool with the Group toggle off on enable", () => {
    setup();
    expect(tools.switcher.element.hidden).toBe(true);
    reviewMode.enable();
    expect(tools.state).toEqual({ tool: "element", group: false });
    expect(tools.switcher.element.hidden).toBe(false);
    expect(surface.calls).toEqual([]);
  });

  it("mounts the surface only for the painting tools and keeps the draft (Req 1.8)", () => {
    setup();
    reviewMode.enable();
    tools.setTool("area");
    addStroke();
    tools.markupChanged();
    tools.setTool("arrow");
    addArrow();
    tools.setTool("area");
    tools.setTool("element");
    expect(surface.calls).toEqual(["mount:area", "mount:arrow", "mount:area", "unmount"]);
    expect(draft.strokes()).toHaveLength(1);
    expect(draft.arrows()).toHaveLength(1);
    expect(reviewMode.state.kind).toBe("select");
  });

  it("keeps an open Composer and its values across switches (Req 1.4)", () => {
    setup();
    reviewMode.enable();
    composer.open(host, {
      version: 1,
      tagName: "div",
      selector: "div",
      stableAttributes: {},
      ariaLabel: null,
      textExcerpt: null,
      relativeX: 0.5,
      relativeY: 0.5,
      viewportWidth: 1024,
      viewportHeight: 768,
    });
    const text = ui.shadow.querySelector("textarea")!;
    const category = ui.shadow.querySelector("select")!;
    text.value = "Button is misaligned";
    category.value = "Bug";
    button("Lasso").click();
    key(document.body, { key: "a" });
    tools.setTool("element");
    expect(composer.isOpen).toBe(true);
    expect(text.value).toBe("Button is misaligned");
    expect(category.value).toBe("Bug");
  });

  it("registers no document or window listener of its own (Req 1.3)", () => {
    const docSpy = vi.spyOn(document, "addEventListener");
    const winSpy = vi.spyOn(window, "addEventListener");
    setup();
    tools.setMode({ kind: "select" });
    tools.setTool("area");
    tools.setGroup(true);
    tools.setTool("arrow");
    tools.setMode({ kind: "off" });
    expect(docSpy).not.toHaveBeenCalled();
    expect(winSpy).not.toHaveBeenCalled();
  });
});

describe("shortcuts", () => {
  it("switches tools and the Group toggle from the page, and passes the bracket keys through", () => {
    setup();
    reviewMode.enable();
    key(document.body, { key: "b" });
    expect(tools.state.tool).toBe("area");
    // Brush sizes are gone: the bracket keys are not shortcuts and are not consumed.
    expect(key(document.body, { key: "]" }).defaultPrevented).toBe(false);
    expect(key(document.body, { key: "[" }).defaultPrevented).toBe(false);
    expect(tools.state).toEqual({ tool: "area", group: false });
    key(document.body, { key: "A" });
    expect(tools.state.tool).toBe("arrow");
    key(document.body, { key: "g" });
    expect(tools.state.group).toBe(true);
    const consumed = key(document.body, { key: "v" });
    expect(tools.state.tool).toBe("element");
    expect(consumed.defaultPrevented).toBe(true);
  });

  it("ignores shortcuts in editable targets, in the Composer and with modifiers", () => {
    setup();
    reviewMode.enable();
    const input = document.createElement("input");
    const editable = document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    document.body.append(input, editable);
    key(input, { key: "b" });
    key(editable, { key: "b" });
    key(document.body, { key: "b", ctrlKey: true });
    key(document.body, { key: "b", altKey: true });
    key(document.body, { key: "b", metaKey: true });
    expect(tools.state.tool).toBe("element");

    composer.open(host, {
      version: 1,
      tagName: "div",
      selector: "div",
      stableAttributes: {},
      ariaLabel: null,
      textExcerpt: null,
      relativeX: 0.5,
      relativeY: 0.5,
      viewportWidth: 1024,
      viewportHeight: 768,
    });
    const cancel = [...ui.shadow.querySelectorAll("button")].find(
      (b) => b.textContent === "Cancel",
    )!;
    for (const node of [ui.shadow.querySelector("textarea")!, cancel]) {
      node.focus();
      expect(ui.shadow.activeElement).toBe(node);
      key(node, { key: "b" });
    }
    expect(tools.state.tool).toBe("element");
  });

  it("undoes with Ctrl+Z, deletes the selected Arrow and clears with Shift+Delete", () => {
    setup();
    reviewMode.enable();
    tools.setTool("arrow");
    addArrow();
    addArrow();
    addStroke();
    key(document.body, { key: "z", ctrlKey: true });
    expect(draft.strokes()).toHaveLength(0);
    // Delete with no Arrow selected passes through.
    expect(key(document.body, { key: "Delete" }).defaultPrevented).toBe(false);
    tools.selectArrow(0);
    key(document.body, { key: "Delete" });
    expect(draft.arrows()).toHaveLength(1);
    expect(tools.selectedArrow).toBeNull();
    key(document.body, { key: "Delete", shiftKey: true });
    expect(draft.isEmpty()).toBe(true);
    expect(layer.calls.filter((c) => c === "redraw").length).toBeGreaterThanOrEqual(3);
  });

  it("runs Done on Enter from the page but not on a focused control", () => {
    const onDone = vi.fn(() => "Composer opened for the area.");
    setup({ onDone });
    reviewMode.enable();
    key(document.body, { key: "Enter" });
    expect(onDone).not.toHaveBeenCalled(); // Element_Tool without a Group: nothing to finish
    tools.setTool("area");
    const undo = button("Undo");
    undo.disabled = false;
    undo.focus();
    key(undo, { key: "Enter" });
    expect(onDone).not.toHaveBeenCalled();
    key(document.body, { key: "Enter" });
    expect(onDone).toHaveBeenCalledWith({ tool: "area", group: false, mode: { kind: "select" } });
    expect(tools.switcher.liveRegion.textContent).toBe("Composer opened for the area.");
  });

  it("leaves Enter to keyboard Markup while a keyboard selection is in progress", () => {
    const onDone = vi.fn();
    setup({ onDone, isKeyboardSelectionActive: () => true });
    reviewMode.enable();
    tools.setTool("area");
    expect(key(document.body, { key: "Enter" }).defaultPrevented).toBe(false);
    expect(onDone).not.toHaveBeenCalled();
  });
});

describe("Escape order", () => {
  it("cancels only the Arrow being drawn, then discards the Markup, then turns off", () => {
    setup();
    reviewMode.enable();
    tools.setTool("arrow");
    addArrow();
    draft.beginArrow(host, 10, 10, FLOW);
    escape();
    expect(draft.activeArrow()).toBeNull();
    expect(draft.arrows()).toHaveLength(1);
    expect(reviewMode.state.kind).toBe("select");
    escape();
    expect(draft.isEmpty()).toBe(true);
    expect(tools.state.tool).toBe("arrow");
    expect(reviewMode.state.kind).toBe("select");
    escape();
    expect(reviewMode.state.kind).toBe("off");
  });

  it("cancels only the Lasso in progress and keeps earlier Lassos (Req 3.2)", () => {
    setup();
    reviewMode.enable();
    tools.setTool("area");
    addStroke();
    draft.beginStroke(host, 0, 0, FLOW);
    escape();
    expect(draft.activeStroke()).toBeNull();
    expect(draft.strokes()).toHaveLength(1);
    expect(reviewMode.state.kind).toBe("select");
  });

  it("closes an open Composer before discarding Markup", () => {
    setup();
    reviewMode.enable();
    tools.setTool("area");
    addStroke();
    composer.open(host, {
      version: 1,
      tagName: "div",
      selector: "div",
      stableAttributes: {},
      ariaLabel: null,
      textExcerpt: null,
      relativeX: 0.5,
      relativeY: 0.5,
      viewportWidth: 1024,
      viewportHeight: 768,
    });
    escape();
    expect(composer.isOpen).toBe(false);
    expect(draft.strokes()).toHaveLength(1);
    escape();
    expect(draft.isEmpty()).toBe(true);
  });

  it("asks before discarding a draft Group and discards it on a second Escape (gap 9)", () => {
    let size = 2;
    const group: GroupPort = {
      get size() {
        return size;
      },
      clear: () => void (size = 0),
    };
    setup({ group });
    reviewMode.enable();
    tools.refresh();
    escape();
    expect(size).toBe(2);
    expect(tools.switcher.element.textContent).toContain("Discard 2 grouped items?");
    expect(tools.switcher.liveRegion.textContent).toContain("Discard 2 grouped items?");
    button("Keep").click();
    expect(size).toBe(2);
    escape();
    escape();
    expect(size).toBe(0);
    expect(reviewMode.state.kind).toBe("select");
    escape();
    expect(reviewMode.state.kind).toBe("off");
  });

  it("cancels a Markup_Edit and keeps a conflict dialog", () => {
    let editOpen = true;
    let conflictShown = true;
    const edit: EditPort = {
      get isOpen() {
        return editOpen;
      },
      cancel: () => void (editOpen = false),
    };
    const focus = vi.fn();
    const conflict: ConflictPort = {
      get isShown() {
        return conflictShown;
      },
      focus,
    };
    setup({ edit, conflict });
    reviewMode.startEdit("f-1");
    tools.setTool("area");
    addStroke();
    escape();
    expect(focus).toHaveBeenCalledTimes(1);
    expect(editOpen).toBe(true);
    conflictShown = false;
    escape();
    expect(editOpen).toBe(false);
    expect(reviewMode.state.kind).toBe("editMarkup");
  });

  it("escapeStep returns the first applicable step", () => {
    const none = {
      arrowInProgress: false,
      lassoInProgress: false,
      hasMarkup: false,
      groupSize: 0,
      groupDiscardAsked: false,
      composerOpen: false,
      editOpen: false,
      conflictShown: false,
    };
    expect(escapeStep(none)).toBeNull();
    expect(escapeStep({ ...none, arrowInProgress: true, hasMarkup: true })).toBe("cancelArrow");
    expect(escapeStep({ ...none, lassoInProgress: true, hasMarkup: true })).toBe("cancelLasso");
    expect(escapeStep({ ...none, arrowInProgress: true, lassoInProgress: true })).toBe(
      "cancelArrow",
    );
    expect(escapeStep({ ...none, hasMarkup: true, groupSize: 1 })).toBe("discardMarkup");
    expect(escapeStep({ ...none, hasMarkup: true, composerOpen: true })).toBeNull();
    expect(escapeStep({ ...none, groupSize: 1 })).toBe("askDiscardGroup");
    expect(escapeStep({ ...none, groupSize: 1, groupDiscardAsked: true })).toBe("discardGroup");
    expect(escapeStep({ ...none, hasMarkup: true, editOpen: true })).toBe("cancelEdit");
    expect(escapeStep({ ...none, editOpen: true, conflictShown: true })).toBe("focusConflict");
  });
});

describe("reattach mode", () => {
  it("offers only the Element_Tool unless the Feedback may be repainted (Req 1.6)", () => {
    expect(offeredTools({ kind: "reattach", feedbackId: "f" }, () => false)).toEqual(["element"]);
    expect(offeredTools({ kind: "reattach", feedbackId: "f" }, () => true)).toEqual([
      "element",
      "area",
      "arrow",
    ]);
    expect(offeredTools({ kind: "off" }, () => true)).toEqual([]);
  });

  it("falls back to the Element_Tool, hides the Group toggle and drops new-Feedback Markup", () => {
    setup({ canRepaint: (id) => id === "area-feedback" });
    reviewMode.enable();
    tools.setTool("area");
    tools.setGroup(true);
    addStroke();
    reviewMode.startReattach("element-feedback");
    expect(tools.state).toEqual({ tool: "element", group: false });
    expect(draft.isEmpty()).toBe(true);
    expect(tools.setTool("area")).toBe(false);
    expect(button("Select element").getAttribute("aria-pressed")).toBe("true");
    expect(() => button("Lasso")).toThrow();
    expect(() => button("Group")).toThrow();
    reviewMode.startReattach("area-feedback");
    expect(tools.setTool("area")).toBe(true);
    expect(surface.calls.at(-1)).toBe("mount:area");
  });
});

describe("teardown", () => {
  it("removes the surface, layer, draft and switcher on Review_Mode off (Req 1.7)", () => {
    let size = 1;
    setup({
      group: {
        get size() {
          return size;
        },
        clear: () => void (size = 0),
      },
    });
    reviewMode.enable();
    tools.setTool("area");
    tools.setGroup(true);
    addStroke();
    reviewMode.disable();
    expect(surface.calls.at(-1)).toBe("unmount");
    expect(layer.calls.at(-1)).toBe("clear");
    expect(draft.isEmpty()).toBe(true);
    expect(size).toBe(0);
    expect(tools.switcher.element.hidden).toBe(true);
    expect(tools.active).toBe(false);
    // Off ignores shortcuts and Escape; the next enable starts fresh.
    expect(tools.setTool("arrow")).toBe(false);
    reviewMode.enable();
    expect(tools.state).toEqual({ tool: "element", group: false });
  });

  it("destroy removes the switcher elements and calls the port destroys", () => {
    const destroySurface = vi.fn();
    const destroyLayer = vi.fn();
    surface.destroy = destroySurface;
    layer.destroy = destroyLayer;
    setup();
    reviewMode.enable();
    tools.setTool("arrow");
    tools.destroy();
    expect(surface.calls.at(-1)).toBe("unmount");
    expect(destroySurface).toHaveBeenCalledTimes(1);
    expect(destroyLayer).toHaveBeenCalledTimes(1);
    expect(tools.switcher.element.isConnected).toBe(false);
    expect(tools.switcher.liveRegion.isConnected).toBe(false);
    tools.destroy();
    expect(destroySurface).toHaveBeenCalledTimes(1);
  });
});

describe("live region", () => {
  it("announces tool changes, counts and the Group toggle (Req 13.3)", () => {
    setup();
    reviewMode.enable();
    const live = tools.switcher.liveRegion;
    expect(live.getAttribute("aria-live")).toBe("polite");
    tools.setTool("area");
    expect(live.textContent).toBe("Lasso tool.");
    addStroke();
    tools.markupChanged();
    expect(live.textContent).toBe("1 lasso, 0 arrows.");
    tools.undo();
    expect(live.textContent).toBe("Undone. 0 lassos, 0 arrows.");
    tools.setGroup(true);
    expect(live.textContent).toBe("Group on.");
  });
});

describe("shortcutAction", () => {
  it("maps the design's shortcut table", () => {
    const k = (key: string, mods: Partial<KeyboardEventInit> = {}) =>
      shortcutAction({
        key,
        ctrlKey: false,
        altKey: false,
        metaKey: false,
        shiftKey: false,
        isComposing: false,
        ...mods,
      });
    expect(k("v")).toEqual({ kind: "tool", tool: "element" });
    expect(k("B", { shiftKey: true })).toEqual({ kind: "tool", tool: "area" });
    expect(k("z", { metaKey: true })).toEqual({ kind: "undo" });
    expect(k("z", { ctrlKey: true, shiftKey: true })).toBeNull();
    expect(k("Delete", { shiftKey: true })).toEqual({ kind: "clear" });
    expect(k("Enter", { isComposing: true })).toBeNull();
    expect(k("x")).toBeNull();
  });
});
