// Feature: annotation-tools, Property 12: Tiny gestures become clicks
// **Validates: Requirements 3.7**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  FLOW,
  TINY_STROKE_SIZE,
  createMarkupDraft,
  type BoxLike,
  type MarkupDraftInit,
} from "../src/paint/markup-draft";

const RUNS = { numRuns: 300 };

/**
 * Markup present before the gesture. `undone` adds a Stroke and undoes it, so the draft is
 * empty again and the gesture is alone.
 */
type Prior = "none" | "stroke" | "arrow" | "base" | "undone";
const priorArb = fc.constantFrom<Prior>("none", "stroke", "arrow", "base", "undone");

/** Host box position, one per recorded point, so the page may scroll during the gesture. */
const boxArb = fc.record({
  left: fc.integer({ min: -500, max: 500 }),
  top: fc.integer({ min: -500, max: 500 }),
});

/**
 * A point given as its host-relative position and the host box at the time it is recorded.
 * Relative offsets stay within 12 px of the start most of the time, so extents around the 8 px
 * boundary are common; a wider range covers large Strokes.
 */
const pointArb = (spread: number) =>
  fc.record({
    dx: fc.oneof(
      fc.integer({ min: -spread, max: spread }),
      fc.double({ min: -spread, max: spread, noNaN: true }),
    ),
    dy: fc.oneof(
      fc.integer({ min: -spread, max: spread }),
      fc.double({ min: -spread, max: spread, noNaN: true }),
    ),
    box: boxArb,
  });

const gestureArb = fc
  .constantFrom(6, 12, 200)
  .chain((spread) => fc.array(pointArb(spread), { minLength: 1, maxLength: 12 }));

function setupDraft(prior: Prior) {
  const host = document.createElement("div");
  let box: BoxLike = { left: 0, top: 0 };
  const init: MarkupDraftInit | undefined =
    prior === "base" ? { base: { host, polygons: [[0, 0, 40, 0, 40, 40]] } } : undefined;
  const draft = createMarkupDraft(() => box, init);
  if (prior === "stroke" || prior === "undone") {
    draft.addStroke({ host, points: [0, 0, 1, 1], brush: 24, layers: [FLOW] });
  }
  if (prior === "undone") draft.undo();
  if (prior === "arrow") {
    draft.addArrow({ host, sx: 0, sy: 0, ex: 30, ey: 0, layers: [FLOW] });
  }
  return { host, draft, setBox: (next: BoxLike) => (box = next) };
}

describe("MarkupDraft tiny gestures (Property 12)", () => {
  it("reports tiny iff the lasso box is under 8 by 8 px, whatever other Markup exists", () => {
    fc.assert(
      fc.property(priorArb, gestureArb, (prior, gesture) => {
        const { host, draft, setBox } = setupDraft(prior);
        expect(draft.isEmpty()).toBe(prior === "none" || prior === "undone");
        const strokesBefore = draft.strokes();
        const canUndoBefore = draft.canUndo();

        // Drive the gesture in viewport coordinates: client = box at that moment + relative.
        const client = gesture.map((p) => [p.box.left + p.dx, p.box.top + p.dy] as const);
        const [first, ...rest] = gesture;
        setBox(first!.box);
        expect(draft.beginStroke(host, client[0]![0], client[0]![1], FLOW)).toBe("started");
        rest.forEach((p, i) => {
          setBox(p.box);
          draft.extendStroke(client[i + 1]![0], client[i + 1]![1]);
        });
        const result = draft.endStroke();

        // Oracle: extent of the host-relative points the model recorded.
        const rel = gesture.map((p, i) => [client[i]![0] - p.box.left, client[i]![1] - p.box.top]);
        const xs = rel.map(([x]) => x!);
        const ys = rel.map(([, y]) => y!);
        const small =
          Math.max(...xs) - Math.min(...xs) < TINY_STROKE_SIZE &&
          Math.max(...ys) - Math.min(...ys) < TINY_STROKE_SIZE;

        if (small) {
          const last = gesture[gesture.length - 1]!;
          const [rx, ry] = rel[rel.length - 1]!;
          expect(result).toEqual({
            kind: "tiny",
            clientX: last.box.left + rx!,
            clientY: last.box.top + ry!,
          });
          // The Stroke is not added and nothing is pushed on the undo stack.
          expect(draft.strokes()).toEqual(strokesBefore);
          expect(draft.canUndo()).toBe(canUndoBefore);
        } else if (result.kind === "degenerate") {
          // A zero-area Lasso is refused: nothing is added or pushed.
          expect(draft.strokes()).toEqual(strokesBefore);
          expect(draft.canUndo()).toBe(canUndoBefore);
        } else {
          expect(result.kind).toBe("accepted");
          const strokes = draft.strokes();
          expect(strokes).toHaveLength(strokesBefore.length + 1);
          expect(strokes[strokes.length - 1]!.points).toEqual(rel.flat());
          expect(draft.canUndo()).toBe(true);
        }
      }),
      RUNS,
    );
  });
});
