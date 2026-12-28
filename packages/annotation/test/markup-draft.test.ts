import { describe, expect, it } from "vitest";
import {
  FLOW,
  MAX_ARROWS,
  MAX_STROKES,
  createMarkupDraft,
  type AddArrowInput,
  type BoxLike,
} from "../src/paint/markup-draft";

// Host boxes are plain values the test moves, standing in for scrolling.
function setup(initial: BoxLike = { left: 100, top: 200 }) {
  const host = document.createElement("div");
  const boxes = new Map<Element, BoxLike>([[host, initial]]);
  const draft = createMarkupDraft((el) => boxes.get(el) ?? { left: 0, top: 0 });
  return { host, boxes, draft };
}

function arrow(host: Element, length: number): AddArrowInput {
  return { host, sx: 0, sy: 0, ex: length, ey: 0, layers: [FLOW] };
}

function paint(
  draft: ReturnType<typeof setup>["draft"],
  host: Element,
  points: [number, number][],
) {
  const [first, ...rest] = points;
  draft.beginStroke(host, first![0], first![1], FLOW);
  for (const [x, y] of rest) draft.extendStroke(x, y);
  return draft.endStroke();
}

describe("MarkupDraft", () => {
  it("stores points relative to the host box at the time each point is recorded", () => {
    const { host, boxes, draft } = setup();
    const fixed = document.createElement("header");
    draft.beginStroke(host, 110, 220, FLOW);
    boxes.set(host, { left: 100, top: 150 }); // the page scrolled 50 px during the Stroke
    draft.extendStroke(130, 170, fixed);
    draft.extendStroke(130, 200);
    const result = draft.endStroke();

    expect(result.kind).toBe("accepted");
    const [stroke] = draft.strokes();
    expect(stroke!.points).toEqual([10, 20, 30, 20, 30, 50]);
    expect([...stroke!.layers]).toEqual([FLOW, fixed]);
  });

  it("undoes Strokes and Arrows from one stack in reverse order", () => {
    const { host, draft } = setup();
    paint(draft, host, [
      [100, 200],
      [160, 260],
      [100, 260],
    ]);
    draft.addArrow(arrow(host, 40));
    paint(draft, host, [
      [300, 300],
      [340, 340],
      [300, 340],
    ]);

    expect(draft.undo()).toBe(true);
    expect(draft.strokes()).toHaveLength(1);
    expect(draft.arrows()).toHaveLength(1);
    expect(draft.undo()).toBe(true);
    expect(draft.arrows()).toHaveLength(0);
    expect(draft.undo()).toBe(true);
    expect(draft.isEmpty()).toBe(true);
    expect(draft.undo()).toBe(false);
  });

  it("refuses the 51st Stroke and the 11th Arrow until an undo", () => {
    const { host, draft } = setup();
    for (let i = 0; i < MAX_STROKES; i++) {
      expect(draft.addStroke({ host, points: [i, 0, i + 20, 20], brush: 8, layers: [FLOW] })).toBe(
        "added",
      );
    }
    expect(draft.beginStroke(host, 0, 0, FLOW)).toBe("limit_reached");
    expect(draft.activeStroke()).toBeNull();
    expect(draft.addStroke({ host, points: [0, 0], brush: 8, layers: [FLOW] })).toBe(
      "limit_reached",
    );

    for (let i = 0; i < MAX_ARROWS; i++) expect(draft.addArrow(arrow(host, 20)).kind).toBe("added");
    expect(draft.addArrow(arrow(host, 20))).toEqual({ kind: "limit_reached" });
    expect(draft.beginArrow(host, 0, 0, FLOW)).toBe("limit_reached");

    draft.undo(); // removes the 10th Arrow
    expect(draft.addArrow(arrow(host, 20)).kind).toBe("added");
    expect(draft.strokes()).toHaveLength(MAX_STROKES);
  });

  it("discards Arrows shorter than 16 px", () => {
    const { host, draft } = setup();
    draft.beginArrow(host, 100, 200, FLOW);
    draft.moveArrow(110, 205);
    expect(draft.activeArrow()).toMatchObject({ sx: 0, sy: 0, ex: 10, ey: 5 });
    expect(draft.endArrow(112, 208)).toEqual({ kind: "too_short" });
    expect(draft.arrows()).toHaveLength(0);
    expect(draft.canUndo()).toBe(false);

    draft.beginArrow(host, 100, 200, FLOW);
    expect(draft.endArrow(100, 216)).toMatchObject({ kind: "added", index: 0 });
  });

  it("cancels only the Arrow being drawn", () => {
    const { host, draft } = setup();
    draft.addArrow(arrow(host, 30));
    draft.beginArrow(host, 100, 200, FLOW);
    draft.cancelArrow();
    expect(draft.activeArrow()).toBeNull();
    expect(draft.endArrow(200, 200)).toEqual({ kind: "idle" });
    expect(draft.arrows()).toHaveLength(1);
  });

  it("reports a lone gesture under 8 by 8 px as tiny without adding it", () => {
    const { host, draft } = setup();
    const result = paint(draft, host, [
      [100, 200],
      [107, 207],
      [104, 203],
    ]);
    expect(result).toEqual({ kind: "tiny", clientX: 104, clientY: 203 });
    expect(draft.isEmpty()).toBe(true);
    expect(draft.canUndo()).toBe(false);

    // 8 px wide is not tiny.
    expect(
      paint(draft, host, [
        [100, 200],
        [108, 200],
        [100, 208],
      ]).kind,
    ).toBe("accepted");
  });

  it("reports a tiny gesture as tiny even when other Markup exists", () => {
    const { host, draft } = setup();
    draft.addArrow(arrow(host, 30));
    expect(
      paint(draft, host, [
        [100, 200],
        [102, 202],
      ]).kind,
    ).toBe("tiny");
    expect(draft.strokes()).toHaveLength(0);
    expect(draft.arrows()).toHaveLength(1);
  });

  it("restores a deleted Arrow at its index on undo", () => {
    const { host, draft } = setup();
    draft.addArrow(arrow(host, 20));
    draft.addArrow(arrow(host, 30));
    draft.addArrow(arrow(host, 40));
    const before = draft.arrows();
    expect(draft.deleteArrow(1)).toBe(true);
    expect(draft.deleteArrow(5)).toBe(false);
    expect(draft.arrows()).toEqual([before[0], before[2]]);
    draft.undo();
    expect(draft.arrows()).toEqual(before);
  });

  it("starts a Markup_Edit with the stored Markup and an empty undo stack", () => {
    const host = document.createElement("section");
    const base = { host, polygons: [[0, 0, 50, 0, 50, 50]] };
    const draft = createMarkupDraft(() => ({ left: 0, top: 0 }), {
      base,
      arrows: [arrow(host, 40)],
    });
    expect(draft.isEmpty()).toBe(false);
    expect(draft.canUndo()).toBe(false);
    expect(draft.undo()).toBe(false);
    expect(draft.base()).toBe(base);

    draft.addStroke({ host, points: [0, 0, 30, 30], brush: 24, layers: [FLOW] });
    expect(draft.clearShape()).toBe(true);
    expect(draft.base()).toBeNull();
    expect(draft.strokes()).toHaveLength(0);
    expect(draft.arrows()).toHaveLength(1);

    draft.undo();
    expect(draft.base()).toBe(base);
    expect(draft.strokes()).toHaveLength(1);
    draft.undo();
    expect(draft.strokes()).toHaveLength(0);
    expect(draft.base()).toBe(base);
    expect(draft.arrows()).toHaveLength(1);
  });

  it("clears all Markup in one undoable step and ignores clear on an empty draft", () => {
    const { host, draft } = setup();
    expect(draft.clear()).toBe(false);
    paint(draft, host, [
      [100, 200],
      [150, 250],
    ]);
    draft.addArrow(arrow(host, 30));
    const before = draft.snapshot();
    expect(draft.clear()).toBe(true);
    expect(draft.isEmpty()).toBe(true);
    draft.undo();
    expect(draft.snapshot()).toEqual(before);
  });

  it("reset drops gestures in progress and the undo stack", () => {
    const { host, draft } = setup();
    draft.addArrow(arrow(host, 30));
    draft.beginStroke(host, 100, 200, FLOW);
    draft.reset();
    expect(draft.isEmpty()).toBe(true);
    expect(draft.activeStroke()).toBeNull();
    expect(draft.canUndo()).toBe(false);
    expect(draft.endStroke()).toEqual({ kind: "idle" });
  });
});
