// MarkupDraft: the unsubmitted Strokes and Arrows of one Feedback item, plus the stored shape
// loaded for a Markup_Edit. A pure model with no DOM writes: elements are opaque handles, and
// geometry comes in through the injected `rectOf`, so property tests can drive it.
//
// Coordinates are stored relative to the top-left corner of the host element's box at the
// moment each point is recorded, so painted Markup stays attached to the page content when the
// page scrolls during or after painting (Req 2.6, 2.7).
//
// One undo stack covers every accepted change (Req 2.5, 15.5). Refused or empty changes push
// nothing. In a Markup_Edit, the stored Markup is passed as the initial state, so the stack
// starts empty and undo reverts only changes made in this edit (Req 17.3).

import { classifyLasso, MAX_LASSO_POINTS } from "./lasso";

/** Layer of a sampled point: a Fixed_Container element, or the page flow. */
export const FLOW: unique symbol = Symbol("pinpoint.flow");
export type LayerKey = Element | typeof FLOW;

/** The part of a box the model reads. `DOMRect` satisfies it. */
export type BoxLike = { readonly left: number; readonly top: number };
export type RectOf = (el: Element) => BoxLike;

export const MAX_LASSOS = 50; // Req 2.4 (assumed)
/** Former name of `MAX_LASSOS`, kept for callers not yet migrated. */
export const MAX_STROKES = MAX_LASSOS;
export const MAX_ARROWS = 10; // Req 15.4 (assumed)
export const MIN_ARROW_LENGTH = 16; // Req 15.3 (assumed), CSS px
export const TINY_STROKE_SIZE = 8; // Req 3.7 (assumed), CSS px

/**
 * `lasso`: a freehand loop through `points`, closed by a straight line to its first point, with
 * `brush` 0. `path`: a legacy brush polyline through `points`. `rect`: a filled rectangle from keyboard Markup,
 * with `points` holding two opposite corners `[x0, y0, x1, y1]`.
 */
export type StrokeShape = "path" | "rect" | "lasso";

export type Stroke = {
  readonly host: Element;
  readonly shape: StrokeShape;
  /** Flat `dx, dy` pairs relative to the host box. */
  readonly points: readonly number[];
  /** Brush diameter in CSS px. 0 for lasso and rect. */
  readonly brush: number;
  readonly layers: ReadonlySet<LayerKey>;
};

export type Arrow = {
  readonly host: Element;
  /** Start and end points relative to the host box. */
  readonly sx: number;
  readonly sy: number;
  readonly ex: number;
  readonly ey: number;
  readonly layers: ReadonlySet<LayerKey>;
};

/** A stored Area shape loaded for a Markup_Edit: polygons of flat `x, y` pairs in host px. */
export type BaseShape = {
  readonly host: Element;
  readonly polygons: readonly (readonly number[])[];
};

export type DraftSnapshot = {
  readonly strokes: readonly Stroke[];
  readonly arrows: readonly Arrow[];
  readonly base: BaseShape | null;
};

type Action =
  | { kind: "stroke"; stroke: Stroke }
  | { kind: "arrow"; arrow: Arrow }
  | { kind: "deleteArrow"; arrow: Arrow; index: number }
  | { kind: "clear"; before: DraftSnapshot }
  | { kind: "clearShape"; base: BaseShape | null; strokes: readonly Stroke[] };

export type BeginResult = "started" | "limit_reached";

export type LassoResult =
  | { kind: "accepted"; stroke: Stroke }
  /**
   * A gesture under 8 by 8 px: not added. The caller selects the element at this viewport point
   * when the draft is empty (Req 2.1) and otherwise ignores it (Req 2.2).
   */
  | { kind: "tiny"; clientX: number; clientY: number }
  /** Large enough but encloses no area, such as a collinear path: not added (Req 2.3). */
  | { kind: "degenerate" }
  | { kind: "limit_reached" }
  /** No Stroke was in progress. */
  | { kind: "idle" };

/** Former name of `LassoResult`. */
export type StrokeResult = LassoResult;

export type ArrowResult =
  | { kind: "added"; arrow: Arrow; index: number }
  | { kind: "too_short" }
  | { kind: "limit_reached" }
  | { kind: "idle" };

export type AddStrokeInput = {
  host: Element;
  shape?: StrokeShape;
  points: readonly number[];
  brush: number;
  layers: Iterable<LayerKey>;
};

export type AddArrowInput = {
  host: Element;
  sx: number;
  sy: number;
  ex: number;
  ey: number;
  layers: Iterable<LayerKey>;
};

export type MarkupDraftInit = {
  /** Stored painted shape of a Markup_Edit. */
  base?: BaseShape | null;
  /** Stored Arrows of a Markup_Edit. They count towards the Arrow limit. */
  arrows?: readonly AddArrowInput[];
};

export interface MarkupDraft {
  // Reading. Arrays are copies; Stroke and Arrow objects are shared and read-only.
  strokes(): readonly Stroke[];
  arrows(): readonly Arrow[];
  base(): BaseShape | null;
  snapshot(): DraftSnapshot;
  /** The Stroke being painted, including its points so far. */
  activeStroke(): Stroke | null;
  /** The Arrow being drawn, with its end at the latest pointer position. */
  activeArrow(): Arrow | null;
  /** True with no Stroke, Arrow or base shape. Gestures in progress do not count. */
  isEmpty(): boolean;
  canUndo(): boolean;

  // Pointer gestures, in viewport coordinates.
  beginStroke(
    host: Element,
    clientX: number,
    clientY: number,
    layer: LayerKey,
  ): BeginResult;
  /** Adds a point to the active Stroke, up to 2000 points; `layer` is given for layer samples. */
  extendStroke(clientX: number, clientY: number, layer?: LayerKey): void;
  endStroke(): LassoResult;
  cancelStroke(): void;
  beginArrow(host: Element, clientX: number, clientY: number, layer: LayerKey): BeginResult;
  moveArrow(clientX: number, clientY: number): void;
  /** Fixes the active Arrow at the release point. Arrows under 16 px are discarded. */
  endArrow(clientX: number, clientY: number, layer?: LayerKey): ArrowResult;
  /** Cancels only the Arrow being drawn (Req 15.10). */
  cancelArrow(): void;

  // Complete shapes in host-relative coordinates (keyboard Markup, tests).
  addStroke(input: AddStrokeInput): "added" | "limit_reached";
  addArrow(input: AddArrowInput): ArrowResult;

  // Edits. Each returns whether it changed the draft and pushed an undo step.
  deleteArrow(index: number): boolean;
  /** Removes every Stroke, Arrow and the base shape. */
  clear(): boolean;
  /** Removes the painted shape: the base shape and every Stroke. Arrows stay. */
  clearShape(): boolean;
  /** Reverts the last accepted change. */
  undo(): boolean;
  /** Replaces the whole state, drops gestures in progress and empties the undo stack. */
  reset(init?: MarkupDraftInit): void;
}

function arrowLength(a: { sx: number; sy: number; ex: number; ey: number }): number {
  return Math.hypot(a.ex - a.sx, a.ey - a.sy);
}

function toArrow(input: AddArrowInput): Arrow {
  return {
    host: input.host,
    sx: input.sx,
    sy: input.sy,
    ex: input.ex,
    ey: input.ey,
    layers: new Set(input.layers),
  };
}

type ActiveStroke = {
  host: Element;
  shape: "lasso";
  points: number[];
  brush: number;
  layers: Set<LayerKey>;
};
type ActiveArrow = {
  host: Element;
  sx: number;
  sy: number;
  ex: number;
  ey: number;
  layers: Set<LayerKey>;
};

export function createMarkupDraft(rectOf: RectOf, init?: MarkupDraftInit): MarkupDraft {
  let strokes: Stroke[] = [];
  let arrows: Arrow[] = [];
  let base: BaseShape | null = null;
  let stack: Action[] = [];
  let stroke: ActiveStroke | null = null;
  let arrow: ActiveArrow | null = null;

  function relative(host: Element, clientX: number, clientY: number): [number, number] {
    const box = rectOf(host);
    return [clientX - box.left, clientY - box.top];
  }

  function isEmpty(): boolean {
    return strokes.length === 0 && arrows.length === 0 && base === null;
  }

  function snapshot(): DraftSnapshot {
    return { strokes: [...strokes], arrows: [...arrows], base };
  }

  function pushArrow(next: Arrow): ArrowResult {
    if (arrows.length >= MAX_ARROWS) return { kind: "limit_reached" };
    if (!(arrowLength(next) >= MIN_ARROW_LENGTH)) return { kind: "too_short" };
    arrows.push(next);
    stack.push({ kind: "arrow", arrow: next });
    return { kind: "added", arrow: next, index: arrows.length - 1 };
  }

  function reset(next?: MarkupDraftInit): void {
    strokes = [];
    arrows = (next?.arrows ?? []).map(toArrow);
    base = next?.base ?? null;
    stack = [];
    stroke = null;
    arrow = null;
  }

  function removeLast<T>(list: T[], item: T): void {
    const i = list.lastIndexOf(item);
    if (i !== -1) list.splice(i, 1);
  }

  reset(init);

  return {
    strokes: () => [...strokes],
    arrows: () => [...arrows],
    base: () => base,
    snapshot,
    activeStroke: () => stroke,
    activeArrow: () => arrow,
    isEmpty,
    canUndo: () => stack.length > 0,

    beginStroke(host, clientX, clientY, layer) {
      stroke = null;
      if (strokes.length >= MAX_STROKES) return "limit_reached";
      const [dx, dy] = relative(host, clientX, clientY);
      stroke = { host, shape: "lasso", points: [dx, dy], brush: 0, layers: new Set([layer]) };
      return "started";
    },

    extendStroke(clientX, clientY, layer) {
      if (stroke === null || stroke.points.length >= MAX_LASSO_POINTS * 2) return;
      const [dx, dy] = relative(stroke.host, clientX, clientY);
      stroke.points.push(dx, dy);
      if (layer !== undefined) stroke.layers.add(layer);
    },

    endStroke() {
      const done = stroke;
      stroke = null;
      if (done === null) return { kind: "idle" };
      if (strokes.length >= MAX_STROKES) return { kind: "limit_reached" };

      const kind = classifyLasso(done.points);
      if (kind === "tiny") {
        const box = rectOf(done.host);
        const n = done.points.length;
        return {
          kind: "tiny",
          clientX: box.left + done.points[n - 2]!,
          clientY: box.top + done.points[n - 1]!,
        };
      }
      if (kind === "degenerate") return { kind: "degenerate" };


      const added: Stroke = done;
      strokes.push(added);
      stack.push({ kind: "stroke", stroke: added });
      return { kind: "accepted", stroke: added };
    },

    cancelStroke() {
      stroke = null;
    },

    beginArrow(host, clientX, clientY, layer) {
      arrow = null;
      if (arrows.length >= MAX_ARROWS) return "limit_reached";
      const [sx, sy] = relative(host, clientX, clientY);
      arrow = { host, sx, sy, ex: sx, ey: sy, layers: new Set([layer]) };
      return "started";
    },

    moveArrow(clientX, clientY) {
      if (arrow === null) return;
      [arrow.ex, arrow.ey] = relative(arrow.host, clientX, clientY);
    },

    endArrow(clientX, clientY, layer) {
      const done = arrow;
      arrow = null;
      if (done === null) return { kind: "idle" };
      [done.ex, done.ey] = relative(done.host, clientX, clientY);
      if (layer !== undefined) done.layers.add(layer);
      return pushArrow(done);
    },

    cancelArrow() {
      arrow = null;
    },

    addStroke(input) {
      if (strokes.length >= MAX_STROKES) return "limit_reached";
      const added: Stroke = {
        host: input.host,
        shape: input.shape ?? "path",
        points: [...input.points],
        brush: input.brush,
        layers: new Set(input.layers),
      };
      strokes.push(added);
      stack.push({ kind: "stroke", stroke: added });
      return "added";
    },

    addArrow(input) {
      return pushArrow(toArrow(input));
    },

    deleteArrow(index) {
      if (!Number.isInteger(index) || index < 0 || index >= arrows.length) return false;
      const [removed] = arrows.splice(index, 1);
      stack.push({ kind: "deleteArrow", arrow: removed!, index });
      return true;
    },

    clear() {
      if (isEmpty()) return false;
      stack.push({ kind: "clear", before: snapshot() });
      strokes = [];
      arrows = [];
      base = null;
      return true;
    },

    clearShape() {
      if (base === null && strokes.length === 0) return false;
      stack.push({ kind: "clearShape", base, strokes: [...strokes] });
      strokes = [];
      base = null;
      return true;
    },

    undo() {
      const action = stack.pop();
      if (action === undefined) return false;
      switch (action.kind) {
        case "stroke":
          removeLast(strokes, action.stroke);
          break;
        case "arrow":
          removeLast(arrows, action.arrow);
          break;
        case "deleteArrow":
          arrows.splice(action.index, 0, action.arrow);
          break;
        case "clear":
          strokes = [...action.before.strokes];
          arrows = [...action.before.arrows];
          base = action.before.base;
          break;
        case "clearShape":
          strokes = [...action.strokes];
          base = action.base;
          break;
      }
      return true;
    },

    reset,
  };
}
