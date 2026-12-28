// annotation-tools task 5.7: the PaintLayer and brush preview (Req 2.2, 2.3, 2.7, 12.1, 15.2,
// 15.6, 16.3).
//
// jsdom has no layout and no canvas, so host boxes, the viewport and the 2D context are supplied
// by the test. The context records every call; the MarkupDraft, PositionLoop and layer are the
// real code. Animation frames are queued and run by the test.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createMarkupDraft, FLOW, type MarkupDraft } from "../src/paint/markup-draft";
import {
  ARROW_HALO_PX,
  ARROW_LINE_PX,
  arrowHead,
  createPaintLayer,
  PAINT_COLORS,
  type LayerRect,
  type PaintContext,
  type PaintLayer,
  type PaintLayerOptions,
} from "../src/paint/paint-layer";
import {
  ARROW_CANVAS_CLASS,
  BASE_STYLES,
  BRUSH_PREVIEW_CLASS,
  GROUP_OUTLINE_CLASS,
  STROKE_CANVAS_CLASS,
} from "../src/styles";
import type { LayerPort } from "../src/tools/tool-controller";
import { createUiRoot, type UiRoot } from "../src/ui-root";

const originalRaf = window.requestAnimationFrame;
const originalCaf = window.cancelAnimationFrame;

/** A 2D context that records calls and style assignments as text. */
class RecordingContext {
  log: string[] = [];
  set lineWidth(v: number) {
    this.log.push(`lineWidth=${v}`);
  }
  set lineCap(v: string) {
    this.log.push(`lineCap=${v}`);
  }
  set lineJoin(v: string) {
    this.log.push(`lineJoin=${v}`);
  }
  set strokeStyle(v: string) {
    this.log.push(`strokeStyle=${v}`);
  }
  set fillStyle(v: string) {
    this.log.push(`fillStyle=${v}`);
  }
  setTransform(...a: number[]) {
    this.log.push(`setTransform(${a.join(",")})`);
  }
  clearRect(...a: number[]) {
    this.log.push(`clearRect(${a.join(",")})`);
  }
  beginPath() {
    this.log.push("beginPath");
  }
  moveTo(x: number, y: number) {
    this.log.push(`moveTo(${x},${y})`);
  }
  lineTo(x: number, y: number) {
    this.log.push(`lineTo(${x},${y})`);
  }
  closePath() {
    this.log.push("closePath");
  }
  arc(x: number, y: number, r: number) {
    this.log.push(`arc(${x},${y},${r})`);
  }
  stroke() {
    this.log.push("stroke");
  }
  fill(rule?: string) {
    this.log.push(rule === undefined ? "fill" : `fill(${rule})`);
  }
  fillRect(...a: number[]) {
    this.log.push(`fillRect(${a.join(",")})`);
  }
  take(): string[] {
    const out = this.log;
    this.log = [];
    return out;
  }
}

let ui: UiRoot;
let draft: MarkupDraft;
let layer: PaintLayer;
let host: HTMLDivElement;
let boxes: Map<Element, { left: number; top: number; width: number; height: number }>;
let viewport: { width: number; height: number };
let ratio: number;
let brush: number | null;
let strokeCtx: RecordingContext;
let arrowCtx: RecordingContext;
let frames: Map<number, FrameRequestCallback>;
let nextFrame: number;

const rectOf = (node: Element): LayerRect =>
  boxes.get(node) ?? { left: 0, top: 0, width: 0, height: 0 };

function flush(): number {
  const pending = [...frames.values()];
  frames.clear();
  for (const cb of pending) cb(0);
  return pending.length;
}

function setup(extra: Partial<PaintLayerOptions> = {}): void {
  layer = createPaintLayer({
    ui,
    draft,
    previewBrush: () => brush,
    rectOf,
    viewport: () => viewport,
    pixelRatio: () => ratio,
    getContext: (canvas) =>
      (canvas.classList.contains(STROKE_CANVAS_CLASS)
        ? strokeCtx
        : arrowCtx) as unknown as PaintContext,
    ...extra,
  });
}

beforeEach(() => {
  frames = new Map();
  nextFrame = 0;
  window.requestAnimationFrame = (cb) => {
    frames.set(++nextFrame, cb);
    return nextFrame;
  };
  window.cancelAnimationFrame = (id) => void frames.delete(id);
  ui = createUiRoot(document);
  host = document.body.appendChild(document.createElement("div"));
  boxes = new Map([[host, { left: 10, top: 20, width: 400, height: 300 }]]);
  viewport = { width: 300, height: 200 };
  ratio = 2;
  brush = 24;
  strokeCtx = new RecordingContext();
  arrowCtx = new RecordingContext();
  draft = createMarkupDraft(rectOf);
  setup();
});

afterEach(() => {
  layer.destroy();
  ui.remove();
  document.body.replaceChildren();
  window.requestAnimationFrame = originalRaf;
  window.cancelAnimationFrame = originalCaf;
});

describe("PaintLayer canvases", () => {
  it("is a LayerPort", () => {
    const port: LayerPort = layer;
    expect(typeof port.redraw).toBe("function");
  });

  it("sizes both canvases to the viewport at devicePixelRatio, after the overlay", () => {
    draft.addStroke({ host, points: [0, 0, 10, 0], brush: 8, layers: [FLOW] });
    layer.redraw();
    flush();
    expect(layer.element.previousElementSibling).toBe(ui.overlay);
    for (const canvas of [layer.strokeCanvas, layer.arrowCanvas]) {
      expect(canvas.width).toBe(600);
      expect(canvas.height).toBe(400);
      expect(canvas.style.width).toBe("300px");
      expect(canvas.style.height).toBe("200px");
    }
    expect(strokeCtx.log).toContain("setTransform(2,0,0,2,0,0)");
  });

  it("stays under a PaintSurface mounted after it", () => {
    const surface = document.createElement("div");
    draft.addStroke({ host, points: [0, 0, 10, 0], brush: 8, layers: [FLOW] });
    layer.redraw();
    flush();
    ui.overlay.after(surface);
    layer.draw();
    flush();
    expect(layer.element.previousElementSibling).toBe(ui.overlay);
    expect(layer.element.nextElementSibling).toBe(surface);
  });

  it("shows Strokes at 40% opacity and Arrows opaque, never as a pointer target", () => {
    expect(BASE_STYLES).toMatch(new RegExp(`\\.${STROKE_CANVAS_CLASS} \\{ opacity: 0\\.4; \\}`));
    expect(BASE_STYLES).toMatch(new RegExp(`\\.${ARROW_CANVAS_CLASS} \\{ opacity: 1; \\}`));
    expect(BASE_STYLES).toMatch(/\.pp-paint-layer \{[^}]*pointer-events: none;/);
    expect(BASE_STYLES).toMatch(/\.pp-paint-canvas \{[^}]*pointer-events: none;/);
  });

  it("draws Strokes opaque, round-capped and offset by the host box", () => {
    draft.addStroke({ host, points: [0, 0, 30, 5], brush: 16, layers: [FLOW] });
    layer.redraw();
    flush();
    const log = strokeCtx.take();
    expect(log).toEqual(
      expect.arrayContaining([
        "lineWidth=16",
        "lineCap=round",
        "lineJoin=round",
        `strokeStyle=${PAINT_COLORS.ink}`,
        "moveTo(10,20)",
        "lineTo(40,25)",
        "stroke",
      ]),
    );
  });

  it("fills base shapes with the even-odd rule and keyboard rectangles as rectangles", () => {
    draft.reset({ base: { host, polygons: [[0, 0, 10, 0, 10, 10]] } });
    draft.addStroke({ host, shape: "rect", points: [50, 40, 10, 20], brush: 24, layers: [FLOW] });
    layer.redraw();
    flush();
    const log = strokeCtx.take();
    expect(log).toEqual(expect.arrayContaining(["moveTo(10,20)", "closePath", "fill(evenodd)"]));
    expect(log).toContain("fillRect(20,40,40,20)");
  });
});

describe("PaintLayer frames", () => {
  it("draws at most once per animation frame", () => {
    draft.beginStroke(host, 10, 20, 24, FLOW);
    layer.draw();
    layer.draw();
    layer.redraw();
    expect(frames.size).toBe(1);
    expect(flush()).toBe(1);
    expect(strokeCtx.take().filter((l) => l.startsWith("clearRect"))).toHaveLength(1);
  });

  it("draws only the new segment during a Stroke", () => {
    draft.beginStroke(host, 10, 20, 24, FLOW);
    layer.draw();
    flush();
    // The first point is a dot.
    expect(strokeCtx.take()).toContain("arc(10,20,12)");

    draft.extendStroke(20, 20);
    draft.extendStroke(30, 25);
    layer.draw();
    flush();
    let log = strokeCtx.take();
    expect(log.some((l) => l.startsWith("clearRect"))).toBe(false);
    expect(log.filter((l) => /^(moveTo|lineTo)/.test(l))).toEqual([
      "moveTo(10,20)",
      "lineTo(20,20)",
      "lineTo(30,25)",
    ]);

    draft.extendStroke(40, 30);
    layer.draw();
    flush();
    log = strokeCtx.take();
    expect(log.some((l) => l.startsWith("clearRect"))).toBe(false);
    expect(log.filter((l) => /^(moveTo|lineTo)/.test(l))).toEqual([
      "moveTo(30,25)",
      "lineTo(40,30)",
    ]);
  });

  it("redraws everything after a scroll moves the host", () => {
    draft.addStroke({ host, points: [0, 0, 10, 0], brush: 8, layers: [FLOW] });
    layer.redraw();
    flush();
    strokeCtx.take();

    boxes.set(host, { left: 10, top: -80, width: 400, height: 300 });
    window.dispatchEvent(new Event("scroll"));
    expect(flush()).toBe(1);
    const log = strokeCtx.take();
    expect(log.some((l) => l.startsWith("clearRect"))).toBe(true);
    expect(log).toEqual(expect.arrayContaining(["moveTo(10,-80)", "lineTo(20,-80)"]));
  });

  it("redraws everything after a resize changes the viewport", () => {
    draft.addStroke({ host, points: [0, 0, 10, 0], brush: 8, layers: [FLOW] });
    layer.redraw();
    flush();
    strokeCtx.take();
    viewport = { width: 500, height: 400 };
    window.dispatchEvent(new Event("resize"));
    flush();
    expect(layer.strokeCanvas.width).toBe(1000);
    expect(strokeCtx.take().some((l) => l.startsWith("clearRect"))).toBe(true);
  });

  it("redraws without the undone Stroke after undo", () => {
    draft.addStroke({ host, points: [0, 0, 10, 0], brush: 8, layers: [FLOW] });
    draft.addStroke({ host, points: [0, 50, 10, 50], brush: 8, layers: [FLOW] });
    layer.redraw();
    flush();
    strokeCtx.take();
    draft.undo();
    layer.redraw();
    flush();
    const log = strokeCtx.take();
    expect(log.some((l) => l.startsWith("clearRect"))).toBe(true);
    expect(log).toContain("moveTo(10,20)");
    expect(log).not.toContain("moveTo(10,70)");
  });

  it("erases a Stroke that ended without being added", () => {
    draft.beginStroke(host, 10, 20, 24, FLOW);
    layer.draw();
    flush();
    strokeCtx.take();
    expect(draft.endStroke().kind).toBe("tiny");
    layer.draw();
    flush();
    // Nothing is left to draw: the canvases are emptied and the layer leaves the shadow root.
    expect(strokeCtx.take().some((l) => l.startsWith("clearRect"))).toBe(true);
    expect(layer.element.isConnected).toBe(false);
  });
});

describe("PaintLayer Arrows", () => {
  it("computes a 14 px arrowhead at the end point", () => {
    const head = arrowHead(0, 0, 100, 0)!;
    expect(head.tip).toEqual([100, 0]);
    expect(head.base).toEqual([86, 0]);
    expect(head.left).toEqual([86, 7]);
    expect(head.right).toEqual([86, -7]);
    expect(arrowHead(5, 5, 5, 5)).toBeNull();
  });

  it("draws Arrows on the opaque canvas: a light halo under a 3 px accent line with a head", () => {
    draft.addArrow({ host, sx: 0, sy: 0, ex: 100, ey: 0, layers: [FLOW] });
    layer.redraw();
    flush();
    expect(strokeCtx.log.some((l) => l.startsWith("moveTo"))).toBe(false);
    const log = arrowCtx.take();
    const halo = log.indexOf(`lineWidth=${ARROW_HALO_PX}`);
    const line = log.indexOf(`lineWidth=${ARROW_LINE_PX}`);
    expect(halo).toBeGreaterThan(-1);
    expect(line).toBeGreaterThan(halo);
    expect(log[halo + 3]).toBe(`strokeStyle=${PAINT_COLORS.halo}`);
    expect(log.slice(line)).toEqual(
      expect.arrayContaining([
        `strokeStyle=${PAINT_COLORS.ink}`,
        "moveTo(10,20)",
        "lineTo(96,20)",
        "moveTo(110,20)",
        "lineTo(96,27)",
        "lineTo(96,13)",
        "fill",
      ]),
    );
  });

  it("follows the Arrow being drawn and keeps it after release", () => {
    draft.beginArrow(host, 10, 20, FLOW);
    draft.moveArrow(60, 20);
    layer.draw();
    flush();
    expect(arrowCtx.take()).toContain("moveTo(60,20)");
    draft.moveArrow(110, 20);
    layer.draw();
    flush();
    expect(arrowCtx.take()).toContain("moveTo(110,20)");
    draft.endArrow(110, 20);
    layer.redraw();
    flush();
    expect(arrowCtx.take()).toContain("moveTo(110,20)");
  });

  it("marks the selected Arrow with a dark outer ring", () => {
    layer.destroy();
    setup({ selectedArrow: () => 0 });
    draft.addArrow({ host, sx: 0, sy: 0, ex: 100, ey: 0, layers: [FLOW] });
    layer.redraw();
    flush();
    expect(arrowCtx.take()).toContain(`strokeStyle=${PAINT_COLORS.selected}`);
  });
});

describe("brush preview", () => {
  it("is a ring of the Brush_Size diameter centered on the pointer", () => {
    layer.pointerAt(100, 50);
    const preview = layer.preview;
    expect(preview.classList.contains(BRUSH_PREVIEW_CLASS)).toBe(true);
    expect(preview.hidden).toBe(false);
    expect(preview.isConnected).toBe(true);
    expect(preview.style.width).toBe("24px");
    expect(preview.style.height).toBe("24px");
    expect(preview.style.transform).toBe("translate(88px, 38px)");
    expect(BASE_STYLES).toMatch(
      /\.pp-brush-preview \{[^}]*border: var\(--pp-border-width\) solid var\(--pp-color-inverse\);[^}]*box-shadow: 0 0 0 1px var\(--pp-color-surface\);/,
    );
  });

  it("follows Brush_Size changes and hides outside the Area_Tool", () => {
    layer.pointerAt(100, 50);
    brush = 48;
    layer.syncPreview();
    expect(layer.preview.style.width).toBe("48px");
    expect(layer.preview.style.transform).toBe("translate(76px, 26px)");
    brush = null;
    layer.syncPreview();
    expect(layer.preview.hidden).toBe(true);
  });
});

describe("Group_Item outlines", () => {
  it("draws a numbered outline per draft Group_Item that follows its element", () => {
    const other = document.body.appendChild(document.createElement("p"));
    boxes.set(other, { left: 200, top: 100, width: 50, height: 30 });
    layer.setGroupItems([
      { element: host, label: "1" },
      { element: other, box: { left: 5, top: 6, width: 20, height: 10 }, label: "2" },
    ]);
    flush();
    const nodes = [...layer.element.querySelectorAll<HTMLElement>(`.${GROUP_OUTLINE_CLASS}`)];
    expect(nodes.map((n) => n.textContent)).toEqual(["1", "2"]);
    expect(nodes[0]!.style.transform).toBe("translate(10px, 20px)");
    expect(nodes[0]!.style.width).toBe("400px");
    expect(nodes[1]!.style.transform).toBe("translate(205px, 106px)");
    expect(nodes[1]!.style.height).toBe("10px");

    boxes.set(other, { left: 200, top: 0, width: 50, height: 30 });
    window.dispatchEvent(new Event("scroll"));
    flush();
    expect(nodes[1]!.style.transform).toBe("translate(205px, 6px)");

    layer.setGroupItems([{ element: other, label: "1" }]);
    expect(layer.element.querySelectorAll(`.${GROUP_OUTLINE_CLASS}`)).toHaveLength(1);
  });
});

describe("clear and destroy", () => {
  it("removes the layer, preview and scroll listeners on clear", () => {
    draft.addStroke({ host, points: [0, 0, 10, 0], brush: 8, layers: [FLOW] });
    layer.pointerAt(10, 10);
    layer.redraw();
    flush();
    expect(layer.element.isConnected).toBe(true);
    draft.reset();
    layer.clear();
    expect(layer.element.isConnected).toBe(false);
    expect(layer.preview.hidden).toBe(true);
    window.dispatchEvent(new Event("scroll"));
    window.dispatchEvent(new Event("resize"));
    expect(frames.size).toBe(0);
  });

  it("refuses work after destroy and is idempotent", () => {
    draft.addStroke({ host, points: [0, 0, 10, 0], brush: 8, layers: [FLOW] });
    layer.redraw();
    layer.destroy();
    layer.destroy();
    flush();
    layer.redraw();
    layer.pointerAt(1, 1);
    expect(frames.size).toBe(0);
    expect(layer.element.isConnected).toBe(false);
  });
});
