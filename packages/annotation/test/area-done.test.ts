// annotation-tools task 6.10: the Done flow of the Area_Tool, from Done to the Composer and back
// (Req 3.1, 3.2, 3.4, 3.5, 3.6, 3.7, 14.2; design "Client error handling").
//
// jsdom has no layout and no canvas, so element boxes, the surface hit test, the elements under a
// point and the 2D context are supplied by the test. The ReviewModeController, ToolController,
// PaintSurface, PaintLayer, MarkupDraft, AreaBuilder, Composer and Notice are the real code; the
// ApiClient is the Host_Interface the integration supplies, recorded here.
import type { Anchor, CreateFeedbackInput, FeedbackDTO } from "@pinpoint/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { generateAnchor } from "../src/anchor-generator";
import type { AreaBuilderEnv } from "../src/area/area-builder";
import { createClickInterceptor, type SelectHandler } from "../src/click-interceptor";
import { createComposer, placeBeside, type Composer } from "../src/composer";
import type { ApiResult } from "../src/hosts";
import { createNotice, SELECTION_ERROR_MESSAGE, type Notice } from "../src/notice";
import { createMarkupDraft, FLOW, type MarkupDraft } from "../src/paint/markup-draft";
import { createPaintLayer, type PaintContext, type PaintLayer } from "../src/paint/paint-layer";
import { createPaintSurface, type PaintSurface } from "../src/paint/paint-surface";
import { createReviewModeController, type ReviewModeController } from "../src/review-mode";
import { STROKE_CANVAS_CLASS } from "../src/styles";
import {
  BROAD_AREA_NOTICE,
  createAreaDoneFlow,
  DONE_MESSAGES,
  type AreaDoneFlow,
} from "../src/tools/area-done";
import { createToolController, type ToolController } from "../src/tools/tool-controller";
import { createUiRoot, type UiRoot } from "../src/ui-root";

type Box = { left: number; top: number; width: number; height: number };

const boxes = new Map<Element, Box>();

/** Gives `node` a fixed viewport box, read by `getBoundingClientRect` and the Anchor_Generator. */
function place(node: Element, left: number, top: number, width: number, height: number): void {
  boxes.set(node, { left, top, width, height });
  node.getBoundingClientRect = () => {
    const b = boxes.get(node)!;
    return {
      ...b,
      x: b.left,
      y: b.top,
      right: b.left + b.width,
      bottom: b.top + b.height,
      toJSON: () => b,
    } as DOMRect;
  };
}

const rectOf = (node: Element) => node.getBoundingClientRect();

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
  priority: "None",
  environment: null,
  pinNumber: 1,
  contentVersion: 1,
  editedAt: null,
});

/** A 2D context that records the name of every call. */
function recordingContext(log: string[]): PaintContext {
  return new Proxy(
    {},
    {
      get: (_target, name) => () => void log.push(String(name)),
      set: () => true,
    },
  ) as unknown as PaintContext;
}

const originalRaf = window.requestAnimationFrame;
const originalCaf = window.cancelAnimationFrame;
let frames: Map<number, FrameRequestCallback>;
let nextFrame: number;

/** Runs the queued animation frames, including frames they queue. */
function runFrames(): void {
  for (let i = 0; i < 10 && frames.size > 0; i++) {
    const pending = [...frames.values()];
    frames.clear();
    for (const cb of pending) cb(0);
  }
}

/** Lets pending promises (the build, the API response) settle. */
const settle = () => new Promise((r) => setTimeout(r, 0));

let ui: UiRoot;
let draft: MarkupDraft;
let notice: Notice;
let composer: Composer;
let layer: PaintLayer;
let surface: PaintSurface;
let flow: AreaDoneFlow;
let tools: ToolController;
let reviewMode: ReviewModeController;
let calls: CreateFeedbackInput[];
let respond: (input: CreateFeedbackInput) => Promise<ApiResult<FeedbackDTO>>;
let strokeLog: string[];
/** Element_Tool selections: the selected element and the point. */
let selections: [Element, number, number][];
/** True while `drag` runs, so the surface hit test returns the surface. */
let overSurface = false;
const $ = (id: string) => document.getElementById(id)!;

/**
 * body (0, 0, 1000, 3000)
 *   header#top, fixed (0, 0, 1000, 60)
 *   section#features (0, 100, 1000, 600) > div#card-a (50, 150, 300, 200)
 */
function page(): void {
  document.body.innerHTML = `
    <header id="top" style="position: fixed"><span id="logo">Logo</span></header>
    <section id="features"><div id="card-a">Fast</div></section>`;
  place(document.documentElement, 0, 0, 1000, 3000);
  place(document.body, 0, 0, 1000, 3000);
  place($("top"), 0, 0, 1000, 60);
  place($("logo"), 10, 10, 100, 40);
  place($("features"), 0, 100, 1000, 600);
  place($("card-a"), 50, 150, 300, 200);
}

/** Wires the components as the integration does, with `builder` as the AreaBuilder environment. */
function setup(builder: AreaBuilderEnv = {}): void {
  ui = createUiRoot(document);
  draft = createMarkupDraft(rectOf);
  notice = createNotice(ui);
  composer = createComposer({
    ui,
    api: {
      createFeedback: (input) => {
        calls.push(input);
        return respond(input);
      },
    },
    onCreated: () => notice.show("Feedback added."),
  });
  layer = createPaintLayer({
    ui,
    draft,
    rectOf,
    viewport: () => ({ width: 1024, height: 768 }),
    pixelRatio: () => 1,
    getContext: (canvas) =>
      canvas.classList.contains(STROKE_CANVAS_CLASS) ? recordingContext(strokeLog) : null,
  });
  // The Element_Tool selection of init.ts: an Anchor at the point, then the Composer.
  const onSelect: SelectHandler = (target, clientX, clientY) => {
    selections.push([target, clientX, clientY]);
    const anchor = generateAnchor(target, clientX, clientY);
    if (!anchor.ok) {
      notice.show(SELECTION_ERROR_MESSAGE, "error");
      return;
    }
    composer.open(target, anchor.value);
  };
  surface = createPaintSurface({
    ui,
    draft,
    // Only a drag is over the bare surface; toolbar and Composer clicks hit their own elements.
    hitTest: () => (overSurface ? surface.element : null),
    elementsAt: () => [$("card-a"), $("features"), document.body, document.documentElement],
    onMarkupChanged: () => tools.markupChanged(),
    onDraw: () => layer.draw(),
    onSelect,
  });
  flow = createAreaDoneFlow({
    draft,
    composer,
    notify: (text, tone) => notice.show(text, tone),
    surface,
    layer,
    onDraftChanged: () => tools.markupChanged(),
    isActive: () => tools.active,
    builder,
  });
  tools = createToolController({
    ui,
    draft,
    surface,
    layer,
    isComposerOpen: () => composer.isOpen,
    onDone: flow.onDone,
  });
  const interceptor = createClickInterceptor({ ui, onSelect });
  reviewMode = createReviewModeController({
    ui,
    hooks: {
      onPointerEvent: (event, ctx) => {
        if (!surface.onPointerEvent(event)) interceptor.onPointerEvent(event, ctx);
      },
      onPointerMove: (event) => void surface.onPointerMove(event),
      onKeydown: (event) => tools.onKeydown(event),
      onEscape: () => tools.onEscape(),
      isComposerOpen: () => composer.isOpen,
      closeComposer: () => composer.close(),
    },
    onChange: (state) => tools.setMode(state),
  });
  reviewMode.enable();
  expect(tools.setTool("area")).toBe(true);
}

/** A pointer or mouse event as jsdom can build it: a MouseEvent with the pointer fields added. */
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

/** pointerdown, moves, pointerup and click on the surface, as a browser sends them. */
function drag(points: [number, number][]): void {
  const on = surface.element;
  overSurface = true;
  const [first, ...rest] = points;
  fire(on, "pointerdown", first![0], first![1]);
  for (const [x, y] of rest) fire(on, "pointermove", x, y);
  const [x, y] = points[points.length - 1]!;
  fire(on, "pointerup", x, y);
  fire(on, "click", x, y);
  overSurface = false;
}

/** One Stroke on card-a from viewport (70, 170) to (170, 170). */
function paintCard(): void {
  expect(
    draft.addStroke({ host: $("card-a"), points: [20, 20, 120, 20], brush: 24, layers: [FLOW] }),
  ).toBe("added");
  tools.markupChanged();
}

/** Chooses Done in the toolbar and waits for the AreaBuilder. */
async function done(): Promise<void> {
  const button = [...tools.switcher.element.querySelectorAll("button")].find(
    (b) => b.textContent === "Done" && !b.hidden,
  );
  expect(button).toBeDefined();
  button!.click();
  await settle();
}

const q = <E extends Element>(selector: string) => ui.shadow.querySelector<E>(selector)!;
const form = () => q<HTMLFormElement>('[role="dialog"]');
const text = () => q<HTMLTextAreaElement>('[name="text"]');
const submit = () => q<HTMLButtonElement>('button[type="submit"]');
/** Priority is required and never None (feedback-improvements Req 5.6). */
const choosePriority = () => (q<HTMLSelectElement>('[name="priority"]').value = "Medium");

/** Review_Mode is on with the Area_Tool, the Composer is closed and the draft is unchanged. */
function expectRefused(strokes: number, arrows = 0): void {
  expect(composer.isOpen).toBe(false);
  expect(calls).toHaveLength(0);
  expect(reviewMode.state.kind).toBe("select");
  expect(tools.active).toBe(true);
  expect(tools.state.tool).toBe("area");
  expect(draft.strokes()).toHaveLength(strokes);
  expect(draft.arrows()).toHaveLength(arrows);
  expect(surface.tool).toBe("area");
  expect(surface.suspended).toBe(false);
}

beforeEach(() => {
  frames = new Map();
  nextFrame = 0;
  window.requestAnimationFrame = (cb) => {
    frames.set(++nextFrame, cb);
    return nextFrame;
  };
  window.cancelAnimationFrame = (id) => void frames.delete(id);
  calls = [];
  respond = (input) => Promise.resolve({ ok: true, data: created(input) });
  strokeLog = [];
  selections = [];
  page();
});

afterEach(() => {
  tools.destroy();
  reviewMode.destroy();
  composer.destroy();
  notice.destroy();
  ui.remove();
  boxes.clear();
  document.body.replaceChildren();
  window.requestAnimationFrame = originalRaf;
  window.cancelAnimationFrame = originalCaf;
});

describe("Done refusals", () => {
  it("asks for Markup when Done has nothing painted, and opens no Composer (Req 3.2)", async () => {
    setup();
    await done();
    expect(notice.element.hidden).toBe(false);
    expect(notice.element.textContent).toBe(DONE_MESSAGES.empty);
    expect(notice.element.textContent).toBe("Draw an area first.");
    expect(ui.shadow.contains(notice.element)).toBe(true);
    expectRefused(0);
  });

  it("keeps the draft and Review_Mode on for Markup over fixed and scrolling content (Req 18.3)", async () => {
    setup();
    paintCard();
    expect(
      draft.addArrow({ host: $("top"), sx: 10, sy: 10, ex: 200, ey: 30, layers: [$("top")] }).kind,
    ).toBe("added");
    await done();
    expect(notice.element.textContent).toBe(DONE_MESSAGES.mixed_layers);
    expect(notice.element.getAttribute("data-tone")).toBe("error");
    expectRefused(1, 1);
  });

  it("keeps the draft and Review_Mode on when the Area is too complex (gap 4)", async () => {
    setup();
    expect(
      draft.addStroke({
        host: $("card-a"),
        points: [20, 20, Number.NaN, 20],
        brush: 24,
        layers: [FLOW],
      }),
    ).toBe("added");
    await done();
    expect(notice.element.textContent).toBe(DONE_MESSAGES.too_complex);
    expect(notice.element.getAttribute("data-tone")).toBe("error");
    expectRefused(1);
  });

  it("shows the selection error and keeps the Strokes and Review_Mode when no Anchor can be made (Req 3.6)", async () => {
    setup({ anchorOf: () => ({ ok: false, error: "no unique selector" }) });
    paintCard();
    await done();
    expect(notice.element.textContent).toBe(SELECTION_ERROR_MESSAGE);
    expect(notice.element.getAttribute("data-tone")).toBe("error");
    expectRefused(1);
    // The reviewer can adjust the Markup and try again.
    drag([
      [80, 200],
      [160, 200],
      [160, 220],
    ]);
    expect(draft.strokes()).toHaveLength(2);
  });

  it("keeps the Composer open with its values and the draft when the create request fails (Req 3.5)", async () => {
    setup();
    respond = () => Promise.resolve({ ok: false, kind: "server", message: "boom" });
    paintCard();
    await done();
    text().value = "Too much padding";
    choosePriority();
    submit().click();
    await settle();
    expect(calls).toHaveLength(1);
    expect(composer.isOpen).toBe(true);
    expect(text().value).toBe("Too much padding");
    expect(draft.strokes()).toHaveLength(1);
    expect(surface.suspended).toBe(true);
    expect(reviewMode.state.kind).toBe("select");
  });
});

describe("Done with Markup", () => {
  it("opens the Composer beside the painted region and sends the Anchor and Area (Req 3.1, 3.5)", async () => {
    setup();
    paintCard();
    const result = await flow.run();
    if (result === null || !result.ok) throw new Error("build failed");

    expect(composer.isOpen).toBe(true);
    expect(composer.target).toBeNull();
    expect(notice.element.textContent).not.toBe(BROAD_AREA_NOTICE);
    // B includes the 12 px brush radius; the Composer goes to its right with the 8 px gap.
    expect(result.rect).toEqual({ left: 58, top: 158, width: 124, height: 24 });
    const box = form().getBoundingClientRect();
    const expected = placeBeside(
      result.rect,
      { width: box.width, height: box.height },
      { width: window.innerWidth, height: window.innerHeight },
    );
    expect(form().style.left).toBe(`${Math.round(expected.left)}px`);
    expect(form().style.top).toBe(`${Math.round(expected.top)}px`);
    expect(form().style.left).toBe("190px");
    expect(form().style.top).toBe("158px");
    // The region stays fixed and visible while the Composer is open (Req 3.3).
    expect(surface.suspended).toBe(true);
    runFrames();
    expect(layer.element.isConnected).toBe(true);

    text().value = "Card title wraps\nOn narrow screens";
    q<HTMLSelectElement>('[name="category"]').value = "Bug";
    choosePriority();
    submit().click();
    await settle();
    expect(calls).toHaveLength(1);
    const sent = calls[0]!;
    expect(sent.title).toBe("Card title wraps");
    expect(sent.body).toBe("On narrow screens");
    expect(sent.category).toBe("Bug");
    expect(sent.anchor).toEqual(result.anchor);
    expect((sent.anchor as Anchor).selector).toBe("div#card-a");
    expect(sent.area).toEqual(result.area);
  });

  it("returns to the Area_Tool with the Strokes when the Composer is cancelled (Req 3.4)", async () => {
    setup();
    paintCard();
    await done();
    expect(composer.isOpen).toBe(true);
    runFrames();
    const strokes = draft.strokes();

    q<HTMLButtonElement>('button[type="button"]').click();
    expect(composer.isOpen).toBe(false);
    expect(calls).toHaveLength(0);
    expect(draft.strokes()).toEqual(strokes);
    expect(tools.state.tool).toBe("area");
    expect(surface.tool).toBe("area");
    expect(surface.suspended).toBe(false);
    runFrames();
    expect(layer.element.isConnected).toBe(true);

    // The surface takes Strokes again, and Done opens the Composer for the adjusted Markup.
    drag([
      [80, 200],
      [160, 200],
      [160, 220],
    ]);
    expect(draft.strokes()).toHaveLength(2);
    await done();
    expect(composer.isOpen).toBe(true);
  });

  it("clears the draft and the PaintLayer after the API confirms (Req 3.5)", async () => {
    setup();
    paintCard();
    await done();
    runFrames();
    expect(strokeLog).toContain("stroke");
    expect(layer.element.isConnected).toBe(true);

    strokeLog.length = 0;
    text().value = "Card title wraps";
    choosePriority();
    submit().click();
    await settle();
    expect(calls).toHaveLength(1);
    expect(composer.isOpen).toBe(false);
    expect(draft.isEmpty()).toBe(true);
    expect(draft.canUndo()).toBe(false);
    expect(surface.suspended).toBe(false);
    expect(notice.element.textContent).toBe("Feedback added.");

    runFrames();
    expect(strokeLog).toContain("clearRect");
    expect(strokeLog).not.toContain("stroke");
    expect(layer.element.isConnected).toBe(false);
    // Review_Mode stays on with the Area_Tool for the next Markup.
    expect(reviewMode.state.kind).toBe("select");
    expect(tools.state.tool).toBe("area");
  });
});

describe("Tiny gestures", () => {
  it("selects the element under the pointer with the Element_Tool behavior and creates no Area (Req 3.7)", async () => {
    setup();
    drag([
      [100, 200],
      [102, 203],
    ]);
    expect(draft.isEmpty()).toBe(true);
    // One selection: the click after the gesture is swallowed by the surface.
    expect(selections).toEqual([[$("card-a"), 102, 203]]);
    expect(composer.isOpen).toBe(true);
    expect(composer.target).toBe($("card-a"));

    text().value = "Wrong word";
    choosePriority();
    submit().click();
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.anchor.selector).toBe("div#card-a");
    expect(calls[0]!.area).toBeUndefined();
  });

  it("ignores a tiny gesture when other Markup exists (Req 2.2)", () => {
    setup();
    paintCard();
    drag([
      [100, 200],
      [102, 203],
    ]);
    expect(selections).toEqual([]);
    expect(draft.strokes()).toHaveLength(1);
    expect(composer.isOpen).toBe(false);
  });
});
