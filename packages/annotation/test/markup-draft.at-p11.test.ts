// Feature: annotation-tools, Property 11: MarkupDraft undo and limits follow a list model
// **Validates: Requirements 2.3, 2.5, 2.8, 15.3, 15.4, 15.5, 17.3**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  FLOW,
  MAX_ARROWS,
  MAX_STROKES,
  MIN_ARROW_LENGTH,
  createMarkupDraft,
  type AddArrowInput,
  type BaseShape,
  type MarkupDraft,
} from "../src/paint/markup-draft";

const RUNS = { numRuns: 200 };

// The reference model. Each Stroke carries a unique id in its first point, and each Arrow a
// unique id in `sy` and its length in `|ex - sx|` (horizontal, so the length is exact).
type ModelArrow = { id: number; len: number };
type ModelState = {
  strokes: readonly number[];
  arrows: readonly ModelArrow[];
  base: BaseShape | null;
};
type ActionKind = "stroke" | "arrow" | "deleteArrow" | "clear" | "clearShape";
type Step = { kind: ActionKind; before: ModelState };

type Op =
  | { kind: "strokes"; count: number }
  | { kind: "arrow"; len: number; sign: 1 | -1 }
  | { kind: "deleteArrow"; index: number }
  | { kind: "clear" }
  | { kind: "clearShape" }
  | { kind: "undo"; count: number };

/** Lengths that cluster around the 16 px threshold, plus exact boundary values. */
const lengthArb = fc.oneof(
  fc.integer({ min: 0, max: 40 }),
  fc.constantFrom(0, 15, 15.99, MIN_ARROW_LENGTH, 16.01),
  fc.double({ min: 0, max: 40, noNaN: true }),
);

const opArb: fc.Arbitrary<Op> = fc.oneof(
  // Bursts of Strokes, so sequences reach the 50 Stroke limit.
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant("strokes" as const),
      count: fc.integer({ min: 1, max: 40 }),
    }),
  },
  {
    weight: 5,
    arbitrary: fc.record({
      kind: fc.constant("arrow" as const),
      len: lengthArb,
      sign: fc.constantFrom(1 as const, -1 as const),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant("deleteArrow" as const),
      index: fc.integer({ min: -1, max: MAX_ARROWS + 1 }),
    }),
  },
  { weight: 1, arbitrary: fc.constant({ kind: "clear" as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: "clearShape" as const }) },
  {
    weight: 3,
    arbitrary: fc.record({
      kind: fc.constant("undo" as const),
      count: fc.integer({ min: 1, max: 3 }),
    }),
  },
);

/** A fresh draft, or a Markup_Edit with a stored base shape and stored Arrows. */
const initArb = fc.record({
  withBase: fc.boolean(),
  // Often near the Arrow limit, since loaded Arrows count towards it.
  loadedLengths: fc.oneof(
    fc.constant<number[]>([]),
    fc.array(fc.integer({ min: MIN_ARROW_LENGTH, max: 200 }), { maxLength: MAX_ARROWS }),
    fc.array(fc.integer({ min: MIN_ARROW_LENGTH, max: 200 }), {
      minLength: MAX_ARROWS - 3,
      maxLength: MAX_ARROWS,
    }),
  ),
});

function observe(draft: MarkupDraft): ModelState {
  const s = draft.snapshot();
  return {
    strokes: s.strokes.map((st) => st.points[0]!),
    arrows: s.arrows.map((a) => ({ id: a.sy, len: Math.abs(a.ex - a.sx) })),
    base: s.base,
  };
}

function isEmpty(m: ModelState): boolean {
  return m.strokes.length === 0 && m.arrows.length === 0 && m.base === null;
}

describe("Property 11: MarkupDraft undo and limits follow a list model", () => {
  it("matches the reference model after every operation", () => {
    fc.assert(
      fc.property(initArb, fc.array(opArb, { maxLength: 60, size: "max" }), (init, ops) => {
        const host = document.createElement("div");
        const draft = createMarkupDraft(() => ({ left: 0, top: 0 }));
        let nextId = 1;
        const arrowInput = (len: number, sign: 1 | -1): AddArrowInput => {
          const id = nextId++;
          return { host, sx: 0, sy: id, ex: sign * len, ey: id, layers: [FLOW] };
        };

        const base: BaseShape | null = init.withBase
          ? { host, polygons: [[0, 0, 40, 0, 40, 40, 0, 40]] }
          : null;
        const loaded = init.loadedLengths.map((len) => arrowInput(len, 1));
        draft.reset({ base, arrows: loaded });

        const initial: ModelState = {
          strokes: [],
          arrows: loaded.map((a) => ({ id: a.sy, len: a.ex })),
          base,
        };
        let model = initial;
        const history: Step[] = [];
        const accept = (kind: ActionKind, next: ModelState) => {
          history.push({ kind, before: model });
          model = next;
        };

        const check = () => {
          expect(observe(draft)).toEqual(model);
          expect(draft.base()).toBe(model.base);
          expect(draft.canUndo()).toBe(history.length > 0);
          expect(draft.isEmpty()).toBe(isEmpty(model));
          expect(model.strokes.length).toBeLessThanOrEqual(MAX_STROKES);
          expect(model.arrows.length).toBeLessThanOrEqual(MAX_ARROWS);
          for (const a of model.arrows) expect(a.len).toBeGreaterThanOrEqual(MIN_ARROW_LENGTH);
        };

        check();
        for (const op of ops) {
          switch (op.kind) {
            case "strokes":
              for (let i = 0; i < op.count; i++) {
                const id = nextId++;
                const result = draft.addStroke({
                  host,
                  points: [id, 0, id, 10],
                  brush: 24,
                  layers: [FLOW],
                });
                if (model.strokes.length >= MAX_STROKES) {
                  expect(result).toBe("limit_reached");
                } else {
                  expect(result).toBe("added");
                  accept("stroke", { ...model, strokes: [...model.strokes, id] });
                }
                check();
              }
              break;

            case "arrow": {
              const input = arrowInput(op.len, op.sign);
              const result = draft.addArrow(input);
              const full = model.arrows.length >= MAX_ARROWS;
              const short = !(op.len >= MIN_ARROW_LENGTH);
              if (full && short) {
                expect(["limit_reached", "too_short"]).toContain(result.kind);
              } else if (full) {
                expect(result.kind).toBe("limit_reached");
              } else if (short) {
                expect(result.kind).toBe("too_short");
              } else {
                expect(result).toMatchObject({ kind: "added", index: model.arrows.length });
                accept("arrow", {
                  ...model,
                  arrows: [...model.arrows, { id: input.sy, len: op.len }],
                });
              }
              check();
              break;
            }

            case "deleteArrow": {
              const valid = op.index >= 0 && op.index < model.arrows.length;
              expect(draft.deleteArrow(op.index)).toBe(valid);
              if (valid) {
                accept("deleteArrow", {
                  ...model,
                  arrows: model.arrows.filter((_, i) => i !== op.index),
                });
              }
              check();
              break;
            }

            case "clear": {
              const changed = !isEmpty(model);
              expect(draft.clear()).toBe(changed);
              if (changed) accept("clear", { strokes: [], arrows: [], base: null });
              check();
              break;
            }

            case "clearShape": {
              const changed = model.base !== null || model.strokes.length > 0;
              expect(draft.clearShape()).toBe(changed);
              if (changed) accept("clearShape", { ...model, strokes: [], base: null });
              check();
              break;
            }

            case "undo":
              for (let i = 0; i < op.count; i++) {
                const step = history.pop();
                const baseBefore = draft.base();
                expect(draft.undo()).toBe(step !== undefined);
                if (step !== undefined) {
                  model = step.before;
                  // Undo changes `base` only through an undone `clearShape` or `clear`.
                  if (draft.base() !== baseBefore) {
                    expect(["clearShape", "clear"]).toContain(step.kind);
                  }
                }
                check();
              }
              break;
          }
        }

        // Undo reverts only changes made in this session: undoing everything returns exactly
        // the loaded state, and one more undo does nothing.
        const pending = history.length;
        let undone = 0;
        while (draft.undo()) undone++;
        expect(undone).toBe(pending);
        expect(observe(draft)).toEqual(initial);
        expect(draft.base()).toBe(initial.base);
        expect(draft.canUndo()).toBe(false);
      }),
      RUNS,
    );
  });
});
