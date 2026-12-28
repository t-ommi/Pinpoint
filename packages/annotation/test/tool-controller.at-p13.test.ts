// Feature: annotation-tools, Property 13: Tool switching keeps state and listeners
//
// For any sequence of tool switches (API, shortcut, toolbar button), Group toggles, Strokes and
// Arrows, with a Composer open or closed:
// - switches leave the draft's Strokes and Arrows as they were;
// - the Composer's Feedback text and Category stay as entered;
// - the listeners on `document` and `window` are exactly the mvp Review_Mode set while
//   Review_Mode is on, and none after it turns off;
// - the tools' own listeners (ToolSwitcher, PaintSurface) do not grow with switching, the
//   surface's are gone on off, and all of them are gone after destroy.
//
// The stack is the real code: ReviewModeController, ToolController, ToolSwitcher, PaintSurface,
// MarkupDraft and Composer. jsdom has no layout, so the surface's hit tests are injected, as in
// paint-surface.test.ts. Listeners are counted by wrapping `EventTarget.prototype` add and
// remove, with `signal` aborts honoured, because every Pinpoint listener uses an AbortSignal.
//
// **Validates: Requirements 1.3, 1.4, 1.7, 1.8, 12.2**
import { CATEGORIES } from "@pinpoint/shared";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createComposer, type Composer } from "../src/composer";
import {
  createMarkupDraft,
  type Arrow,
  type MarkupDraft,
  type Stroke,
} from "../src/paint/markup-draft";
import { createPaintSurface, type PaintSurface } from "../src/paint/paint-surface";
import { createReviewModeController, type ReviewModeController } from "../src/review-mode";
import { PAINT_SURFACE_CLASS } from "../src/styles";
import {
  createToolController,
  isPaintingTool,
  type SelectionTool,
  type ToolController,
} from "../src/tools/tool-controller";
import { createUiRoot, type UiRoot } from "../src/ui-root";

// ---------------------------------------------------------------------------------------------
// Listener tracking

type Entry = {
  target: EventTarget;
  type: string;
  listener: unknown;
  capture: boolean;
  signal: AbortSignal | undefined;
  removed: boolean;
};

let entries: Entry[] = [];

function captureOf(options: boolean | EventListenerOptions | undefined): boolean {
  return typeof options === "boolean" ? options : options?.capture === true;
}

const isActive = (e: Entry) => !e.removed && e.signal?.aborted !== true;

/**
 * Wraps `EventTarget.prototype` (every Node) and the window objects. jsdom's window carries its
 * own `addEventListener` rather than the prototype's, so it is wrapped separately; a listener
 * reaching both wrappers is recorded once.
 */
function trackListeners(): void {
  entries = [];
  const targets = new Set<EventTarget>([EventTarget.prototype]);
  if (document.defaultView !== null) targets.add(document.defaultView);
  targets.add(window);
  for (const target of targets) wrap(target);
}

function wrap(obj: EventTarget): void {
  const realAdd = obj.addEventListener;
  const realRemove = obj.removeEventListener;
  vi.spyOn(obj, "addEventListener").mockImplementation(function (
    this: EventTarget,
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ) {
    const capture = captureOf(options);
    const signal = typeof options === "object" ? options.signal : undefined;
    const duplicate = entries.some(
      (e) =>
        isActive(e) &&
        e.target === this &&
        e.type === type &&
        e.listener === listener &&
        e.capture === capture,
    );
    // jsdom's selector engine (nwsapi) adds `mouseover` and `mouseout` capture listeners to the
    // document when it sets up for a query. They are jsdom's, not the page's or Pinpoint's.
    const jsdomInternal = /[\\/]nwsapi[\\/]/.test(new Error().stack ?? "");
    if (listener !== null && !duplicate && !jsdomInternal && signal?.aborted !== true) {
      entries.push({ target: this, type, listener, capture, signal, removed: false });
    }
    realAdd.call(this, type, listener, options);
  });
  vi.spyOn(obj, "removeEventListener").mockImplementation(function (
    this: EventTarget,
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | EventListenerOptions,
  ) {
    const capture = captureOf(options);
    for (const e of entries) {
      if (
        e.target === this &&
        e.type === type &&
        e.listener === listener &&
        e.capture === capture
      ) {
        e.removed = true;
      }
    }
    realRemove.call(this, type, listener, options);
  });
}

function pageLabel(target: EventTarget): string | null {
  if (target === document) return "document";
  if (target === document.documentElement) return "documentElement";
  if (target === document.defaultView || target === window) return "window";
  return null;
}

/** The active listeners on `document`, `<html>` and `window`, as a sorted signature list. */
function pageListeners(): string[] {
  return entries
    .filter(isActive)
    .flatMap((e) => {
      const label = pageLabel(e.target);
      return label === null ? [] : [`${label}:${e.type}:${e.capture ? "capture" : "bubble"}`];
    })
    .sort();
}

// ---------------------------------------------------------------------------------------------
// The stack

const VIEWPORT = { width: 800, height: 600 };

const ANCHOR = {
  version: 1 as const,
  tagName: "div",
  selector: "div",
  stableAttributes: {},
  ariaLabel: null,
  textExcerpt: null,
  relativeX: 0.5,
  relativeY: 0.5,
  viewportWidth: 1024,
  viewportHeight: 768,
};

type Stack = {
  ui: UiRoot;
  host: HTMLElement;
  draft: MarkupDraft;
  composer: Composer;
  surface: PaintSurface;
  tools: ToolController;
  reviewMode: ReviewModeController;
  /** Entries that existed before the tools were created (Composer, earlier runs). */
  before: Set<Entry>;
  setHit(on: boolean): void;
};

function buildStack(): Stack {
  const ui = createUiRoot(document);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const draft = createMarkupDraft((el) => el.getBoundingClientRect());
  const composer = createComposer({
    ui,
    api: { createFeedback: () => new Promise(() => {}) },
    onCreated: () => {},
  });
  const before = new Set(entries);
  let hit = false;
  // The surface callbacks run only during gestures, after `tools` exists.
  const surface = createPaintSurface({
    ui,
    draft,
    onMarkupChanged: () => tools.markupChanged(),
    hitTest: () => (hit ? surface.element : null),
    elementsAt: () => [host],
    frames: { request: () => 0, cancel: () => {} },
    viewport: () => VIEWPORT,
  });
  const tools = createToolController({
    ui,
    draft,
    surface,
    isComposerOpen: () => composer.isOpen,
  });
  const reviewMode = createReviewModeController({
    ui,
    hooks: {
      onKeydown: (event) => tools.onKeydown(event),
      onEscape: () => tools.onEscape(),
      onPointerEvent: (event) => void surface.onPointerEvent(event),
      onPointerMove: (event) => void surface.onPointerMove(event),
      isComposerOpen: () => composer.isOpen,
      closeComposer: () => composer.close(),
    },
    onChange: (state) => tools.setMode(state),
  });
  return {
    ui,
    host,
    draft,
    composer,
    surface,
    tools,
    reviewMode,
    before,
    setHit: (on) => void (hit = on),
  };
}

function teardownStack(s: Stack): void {
  s.reviewMode.destroy();
  s.tools.destroy();
  s.composer.destroy();
  s.ui.remove();
  document.body.replaceChildren();
}

/** Active listeners the tools added: on the PaintSurface and on ToolSwitcher elements. */
function toolListeners(s: Stack): { surface: number; switcher: number } {
  let surface = 0;
  let switcher = 0;
  for (const e of entries) {
    if (!isActive(e) || s.before.has(e)) continue;
    const t = e.target;
    if (t === s.surface.element) surface += 1;
    else if (
      t instanceof Node &&
      (s.tools.switcher.element.contains(t) || s.tools.switcher.liveRegion.contains(t))
    ) {
      switcher += 1;
    }
  }
  return { surface, switcher };
}

/** A pointer event as jsdom can build it: a MouseEvent with the pointer fields added. */
function fire(target: EventTarget, type: string, x: number, y: number): void {
  const event = new MouseEvent(type, {
    bubbles: true,
    composed: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    button: 0,
  });
  if (type.startsWith("pointer")) {
    Object.defineProperties(event, {
      pointerId: { value: 1 },
      pointerType: { value: "mouse" },
    });
  }
  target.dispatchEvent(event);
}

/** pointerdown, a move, pointerup and the click a browser sends after them, on the surface. */
function gesture(s: Stack, x: number, y: number, dx: number, dy: number): void {
  const on = s.surface.element;
  s.setHit(true);
  fire(on, "pointerdown", x, y);
  // A right-angle path, so a Lasso has a non-zero area.
  fire(on, "pointermove", x + dx, y);
  fire(on, "pointermove", x + dx, y + dy);
  fire(on, "pointerup", x + dx, y + dy);
  fire(on, "click", x + dx, y + dy);
  s.setHit(false);
}

function key(target: EventTarget, k: string): void {
  target.dispatchEvent(
    new KeyboardEvent("keydown", { key: k, bubbles: true, composed: true, cancelable: true }),
  );
}

const TOOL_KEYS: Record<SelectionTool, string> = { element: "v", area: "b", arrow: "a" };

// ---------------------------------------------------------------------------------------------
// Operations

type Op =
  | { kind: "tool"; tool: SelectionTool; via: "api" | "key" | "button" }
  | { kind: "group"; via: "api" | "key" | "button" }
  | { kind: "paint"; x: number; y: number; dx: number; dy: number }
  | { kind: "openComposer"; text: string; category: (typeof CATEGORIES)[number] }
  | { kind: "closeComposer" };

const via = fc.constantFrom("api" as const, "key" as const, "button" as const);
const span = fc
  .tuple(fc.integer({ min: 20, max: 150 }), fc.boolean())
  .map(([n, neg]) => (neg ? -n : n));

const opArb: fc.Arbitrary<Op> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant("tool" as const),
      tool: fc.constantFrom<SelectionTool>("element", "area", "arrow"),
      via,
    }),
  },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant("group" as const), via }) },
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant("paint" as const),
      // Away from the 40 px edge zones, so no auto-scroll; every gesture is at least 20 px on
      // both axes, so no Lasso is tiny and no Arrow is too short.
      x: fc.integer({ min: 200, max: 600 }),
      y: fc.integer({ min: 200, max: 400 }),
      dx: span,
      dy: span,
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant("openComposer" as const),
      text: fc.string({ maxLength: 60 }),
      category: fc.constantFrom(...CATEGORIES),
    }),
  },
  { weight: 1, arbitrary: fc.constant({ kind: "closeComposer" as const }) },
);

type ComposerValues = { text: string; category: string } | null;

function composerValues(s: Stack): ComposerValues {
  if (!s.composer.isOpen) return null;
  const text = s.ui.shadow.querySelector("textarea")!;
  const category = s.ui.shadow.querySelector("select")!;
  return { text: text.value, category: category.value };
}

/** The same Stroke or Arrow objects in the same order. */
function expectSameItems(
  now: readonly (Stroke | Arrow)[],
  before: readonly (Stroke | Arrow)[],
): void {
  expect(now).toHaveLength(before.length);
  now.forEach((item, i) => expect(item).toBe(before[i]));
}

function apply(s: Stack, op: Op): void {
  const { tools } = s;
  switch (op.kind) {
    case "tool":
      if (op.via === "api") tools.setTool(op.tool);
      else if (op.via === "key") key(document.body, TOOL_KEYS[op.tool]);
      else
        tools.switcher.element
          .querySelector<HTMLButtonElement>(`[data-tool="${op.tool}"]`)!
          .click();
      return;
    case "group":
      if (op.via === "api") tools.setGroup(!tools.state.group);
      else if (op.via === "key") key(document.body, "g");
      else
        tools.switcher.element.querySelector<HTMLButtonElement>('[data-action="group"]')!.click();
      return;
    case "paint":
      gesture(s, op.x, op.y, op.dx, op.dy);
      return;
    case "openComposer": {
      s.composer.open(s.host, ANCHOR);
      s.ui.shadow.querySelector("textarea")!.value = op.text;
      s.ui.shadow.querySelector("select")!.value = op.category;
      return;
    }
    case "closeComposer":
      s.composer.close();
      return;
  }
}

// ---------------------------------------------------------------------------------------------

beforeEach(() => {
  trackListeners();
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("Property 13: Tool switching keeps state and listeners", () => {
  it("keeps the draft, the Composer values and the listener sets across any switch sequence", () => {
    // The mvp listener set: a ReviewModeController with no tool hooks.
    const mvpUi = createUiRoot(document);
    const mvp = createReviewModeController({ ui: mvpUi });
    mvp.enable();
    const mvpSet = pageListeners();
    mvp.destroy();
    mvpUi.remove();
    // The tracker sees both targets.
    expect(mvpSet).toContain("document:keydown:capture");
    expect(mvpSet).toContain("window:scroll:capture");
    expect(pageListeners()).toEqual([]);

    fc.assert(
      fc.property(
        fc.array(opArb, { minLength: 1, maxLength: 30 }),
        fc.boolean(),
        (ops, endWithDestroy) => {
          expect(pageListeners()).toEqual([]);
          const s = buildStack();
          try {
            const switcherBase = toolListeners(s).switcher;
            expect(switcherBase).toBeGreaterThan(0);
            s.reviewMode.enable();
            expect(pageListeners()).toEqual(mvpSet);

            let surfaceSize: number | null = null;
            let expected = { tool: s.tools.state.tool, group: s.tools.state.group };
            let values: ComposerValues = null;

            for (const op of ops) {
              const strokes = [...s.draft.strokes()];
              const arrows = [...s.draft.arrows()];
              const wasPainting = isPaintingTool(s.tools.state.tool);
              apply(s, op);

              // Tool and Group state follow the operation.
              if (op.kind === "tool") expected = { ...expected, tool: op.tool };
              if (op.kind === "group") expected = { ...expected, group: !expected.group };
              expect({ tool: s.tools.state.tool, group: s.tools.state.group }).toEqual(expected);

              // The draft: switches and Composer changes keep it; a gesture adds one item.
              if (op.kind === "paint" && wasPainting) {
                const area = s.tools.state.tool === "area";
                const grown = area ? s.draft.strokes() : s.draft.arrows();
                const prior = area ? strokes : arrows;
                const limit = area ? 50 : 10;
                expectSameItems(grown.slice(0, prior.length), prior);
                expect(grown).toHaveLength(Math.min(prior.length + 1, limit));
                expectSameItems(
                  area ? s.draft.arrows() : s.draft.strokes(),
                  area ? arrows : strokes,
                );
              } else {
                expectSameItems(s.draft.strokes(), strokes);
                expectSameItems(s.draft.arrows(), arrows);
              }

              // The Composer and its values stay as entered (Req 1.4).
              if (op.kind === "openComposer") values = composerValues(s);
              if (op.kind === "closeComposer") values = null;
              expect(s.composer.isOpen).toBe(values !== null);
              expect(composerValues(s)).toEqual(values);

              // Listeners: the mvp set on document and window, the switcher's own set, and the
              // surface's set only while a painting tool is active (Req 1.3, 12.2).
              expect(pageListeners()).toEqual(mvpSet);
              const own = toolListeners(s);
              expect(own.switcher).toBe(switcherBase);
              if (isPaintingTool(s.tools.state.tool)) {
                expect(own.surface).toBeGreaterThan(0);
                surfaceSize ??= own.surface;
                expect(own.surface).toBe(surfaceSize);
              } else {
                expect(own.surface).toBe(0);
              }
              expect(s.reviewMode.state.kind).toBe("select");
            }

            if (endWithDestroy) {
              // Destroy while on: everything the tools added goes; Review_Mode keeps its own set.
              s.tools.destroy();
              expect(toolListeners(s)).toEqual({ surface: 0, switcher: 0 });
              expect(pageListeners()).toEqual(mvpSet);
              s.reviewMode.destroy();
            } else {
              // Off: no document or window listener, no surface (Req 1.7).
              s.reviewMode.disable();
              expect(pageListeners()).toEqual([]);
              expect(toolListeners(s).surface).toBe(0);
              expect(s.ui.shadow.querySelector(`.${PAINT_SURFACE_CLASS}`)).toBeNull();
              expect(s.tools.switcher.element.hidden).toBe(true);
              s.tools.destroy();
              expect(toolListeners(s)).toEqual({ surface: 0, switcher: 0 });
            }
            expect(pageListeners()).toEqual([]);
          } finally {
            teardownStack(s);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
