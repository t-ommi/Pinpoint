// lasso-area-tool task 6.1: edge cases of the Lasso gesture and the Done flow.
// Collinear path (Req 2.3), the 50 Lasso limit (Req 2.4), the 2000 point cap (Req 2.5) and a
// refused Area keeping the Lassos (Req 4.7).
//
// jsdom has no layout, so element boxes and hit tests are supplied by the test. The MarkupDraft,
// PaintSurface, PaintLayer, ToolController, AreaBuilder, Composer and Notice are the real code.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createClickInterceptor } from "../src/click-interceptor";
import { createComposer, type Composer } from "../src/composer";
import { createReviewModeController, type ReviewModeController } from "../src/review-mode";
import { createNotice, type Notice } from "../src/notice";
import { MAX_LASSO_POINTS } from "../src/paint/lasso";
import { createMarkupDraft, FLOW, MAX_LASSOS, type MarkupDraft } from "../src/paint/markup-draft";
import { createPaintLayer, type PaintLayer } from "../src/paint/paint-layer";
import { createPaintSurface, type PaintSurface } from "../src/paint/paint-surface";
import { createAreaDoneFlow, DONE_MESSAGES, type AreaDoneFlow } from "../src/tools/area-done";
import { createToolController, type ToolController } from "../src/tools/tool-controller";
import { createUiRoot, type UiRoot } from "../src/ui-root";

const HOST_BOX = { left: 50, top: 150, width: 300, height: 200 };

let ui: UiRoot;
let draft: MarkupDraft;
let notice: Notice;
let composer: Composer;
let layer: PaintLayer;
let surface: PaintSurface;
let tools: ToolController;
let flow: AreaDoneFlow;
let card: HTMLElement;
let notes: { text: string; tone: string }[];
let selections: Element[];
let active: boolean;
let reviewMode: ReviewModeController;
let interceptor: ReturnType<typeof createClickInterceptor>;

const settle = () => new Promise((r) => setTimeout(r, 0));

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
  const [first, ...rest] = points;
  fire(on, "pointerdown", first![0], first![1]);
  for (const [x, y] of rest) fire(on, "pointermove", x, y);
  const [x, y] = points[points.length - 1]!;
  fire(on, "pointerup", x, y);
  fire(on, "click", x, y);
}

/** A triangle with a distinct size per index, well inside the host box. */
const triangle = (i: number): [number, number][] => [
  [100, 200],
  [140 + (i % 5), 200],
  [140 + (i % 5), 240],
];

beforeEach(() => {
  document.body.innerHTML = `<div id="card"></div>`;
  card = document.getElementById("card")!;
  card.getBoundingClientRect = () =>
    ({
      ...HOST_BOX,
      x: HOST_BOX.left,
      y: HOST_BOX.top,
      right: HOST_BOX.left + HOST_BOX.width,
      bottom: HOST_BOX.top + HOST_BOX.height,
      toJSON: () => HOST_BOX,
    }) as DOMRect;
  notes = [];
  selections = [];
  active = true;
  ui = createUiRoot(document);
  draft = createMarkupDraft((el) => el.getBoundingClientRect());
  notice = createNotice(ui);
  composer = createComposer({
    ui,
    api: { createFeedback: () => Promise.resolve({ ok: false, kind: "server", message: "x" }) },
    onCreated: () => {},
  });
  layer = createPaintLayer({
    ui,
    draft,
    rectOf: (el) => el.getBoundingClientRect(),
    viewport: () => ({ width: 1024, height: 768 }),
    pixelRatio: () => 1,
    getContext: () => null,
  });
  surface = createPaintSurface({
    ui,
    draft,
    hitTest: () => surface.element,
    elementsAt: () => [card, document.body, document.documentElement],
    onMarkupChanged: () => tools.markupChanged(),
    onStrokeEnd: (result) => tools.lassoEnded(result),
    onDraw: () => layer.draw(),
    onSelect: (target) => void selections.push(target),
  });
  flow = createAreaDoneFlow({
    draft,
    composer,
    notify: (text, tone) => {
      notes.push({ text, tone });
      notice.show(text, tone);
    },
    surface,
    layer,
    onDraftChanged: () => tools.markupChanged(),
    isActive: () => active,
  });
  tools = createToolController({
    ui,
    draft,
    surface,
    layer,
    isComposerOpen: () => composer.isOpen,
    onDone: flow.onDone,
    notify: (text, tone) => void notes.push({ text, tone }),
  });
  interceptor = createClickInterceptor({ ui, onSelect: (target) => void selections.push(target) });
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
});

afterEach(() => {
  tools.destroy();
  reviewMode.destroy();
  composer.destroy();
  notice.destroy();
  ui.remove();
  document.body.replaceChildren();
});

describe("collinear Lasso (Req 2.3)", () => {
  it.each([
    [
      "horizontal",
      [
        [100, 200],
        [150, 200],
        [200, 200],
      ] as [number, number][],
    ],
    [
      "diagonal",
      [
        [100, 200],
        [140, 240],
        [180, 280],
      ] as [number, number][],
    ],
    [
      "out and back",
      [
        [100, 200],
        [200, 200],
        [100, 200],
      ] as [number, number][],
    ],
  ])("discards a %s path, adds nothing and asks for a closed loop", (_name, path) => {
    drag(path);
    expect(draft.strokes()).toHaveLength(0);
    expect(draft.isEmpty()).toBe(true);
    expect(draft.canUndo()).toBe(false);
    expect(selections).toEqual([]);
    expect(notes).toEqual([{ text: "Draw a closed loop around the area.", tone: "error" }]);
  });

  it("keeps earlier Lassos when a later one is collinear", () => {
    drag(triangle(0));
    expect(draft.strokes()).toHaveLength(1);
    notes.length = 0;
    drag([
      [100, 300],
      [200, 300],
    ]);
    expect(draft.strokes()).toHaveLength(1);
    expect(notes.map((n) => n.text)).toEqual(["Draw a closed loop around the area."]);
  });
});

describe("Lasso limit (Req 2.4)", () => {
  it("ignores the 51st Lasso with a notice until one is undone", () => {
    for (let i = 0; i < MAX_LASSOS; i++) drag(triangle(i));
    expect(draft.strokes()).toHaveLength(MAX_LASSOS);
    expect(MAX_LASSOS).toBe(50);
    notes.length = 0;

    drag(triangle(0));
    expect(draft.strokes()).toHaveLength(MAX_LASSOS);
    expect(draft.activeStroke()).toBeNull();
    expect(selections).toEqual([]);
    expect(notes).toEqual([
      { text: `Limit of ${MAX_LASSOS} lassos reached. Undo a lasso to add more.`, tone: "error" },
    ]);

    expect(draft.undo()).toBe(true);
    expect(draft.strokes()).toHaveLength(MAX_LASSOS - 1);
    notes.length = 0;
    drag(triangle(1));
    expect(draft.strokes()).toHaveLength(MAX_LASSOS);
    expect(notes.some((n) => n.tone === "error")).toBe(false);
  });
});

describe("Lasso point cap (Req 2.5)", () => {
  it("stops adding points at 2000 and closes the Lasso at the last accepted point", () => {
    expect(MAX_LASSO_POINTS).toBe(2000);
    // A big square sampled with 3000 points along its edges, so the cut falls mid-path.
    const total = 3000;
    const path: [number, number][] = [];
    for (let i = 0; i < total; i++) {
      const t = i / total;
      path.push([60 + Math.min(1, t * 2) * 200, 160 + Math.max(0, t * 2 - 1) * 150 + 0.01 * i]);
    }
    drag(path);

    const [lasso] = draft.strokes();
    expect(draft.strokes()).toHaveLength(1);
    expect(lasso!.shape).toBe("lasso");
    expect(lasso!.points.length).toBe(MAX_LASSO_POINTS * 2);
    // The path is cut at the 2000th point: the last stored point is path[1999] (host-relative).
    const [lx, ly] = path[MAX_LASSO_POINTS - 1]!;
    expect(lasso!.points[lasso!.points.length - 2]).toBeCloseTo(lx - HOST_BOX.left, 6);
    expect(lasso!.points[lasso!.points.length - 1]).toBeCloseTo(ly - HOST_BOX.top, 6);
  });

  it("keeps exactly 2000 points however many are offered to the draft", () => {
    expect(draft.beginStroke(card, 100, 200, FLOW)).toBe("started");
    for (let i = 1; i < 5000; i++) draft.extendStroke(100 + (i % 90), 200 + Math.floor(i / 60));
    expect(draft.activeStroke()!.points).toHaveLength(MAX_LASSO_POINTS * 2);
    expect(draft.endStroke().kind).toBe("accepted");
    expect(draft.strokes()[0]!.points).toHaveLength(MAX_LASSO_POINTS * 2);
  });
});

describe("refused Area keeps the Lassos (Req 4.7)", () => {
  it("shows the too-complex error and keeps the Lassos, Review_Mode and the Area_Tool", async () => {
    drag(triangle(0));
    // A Lasso whose coordinates the Area computation refuses.
    expect(
      draft.addStroke({
        host: card,
        shape: "lasso",
        points: [10, 10, Number.NaN, 10, 60, 60],
        brush: 0,
        layers: [FLOW],
      }),
    ).toBe("added");
    tools.markupChanged();
    const before = draft.strokes();
    notes.length = 0;

    const result = await flow.run();
    expect(result).toEqual({ ok: false, reason: "too_complex" });
    expect(notes).toEqual([{ text: DONE_MESSAGES.too_complex, tone: "error" }]);
    expect(notice.element.textContent).toBe(DONE_MESSAGES.too_complex);
    expect(composer.isOpen).toBe(false);
    expect(draft.strokes()).toEqual(before);
    expect(draft.strokes()).toHaveLength(2);
    expect(surface.suspended).toBe(false);
    expect(tools.active).toBe(true);
    expect(tools.state.tool).toBe("area");

    // The reviewer can undo the offending Lasso and finish.
    expect(draft.undo()).toBe(true);
    tools.markupChanged();
    await settle();
    const retry = await flow.run();
    expect(retry?.ok).toBe(true);
    expect(composer.isOpen).toBe(true);
  });
});
