// Feature: annotation-tools, Property 14: Escape order
// **Validates: Requirements 2.10, 15.10, 17.7**
//
// One Escape performs exactly the first applicable step of the design's Escape order, and
// repeated Escapes reach Review_Mode off from any state except while a Markup_Conflict is shown.
// Checked on the pure `escapeStep` and on the ToolController wired to a real
// ReviewModeController, MarkupDraft and Composer. The GroupDraft, MarkupEditFlow and
// ConflictDialog are later tasks, so they enter through their small controller ports.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createComposer } from "../src/composer";
import { createMarkupDraft, FLOW } from "../src/paint/markup-draft";
import { createReviewModeController } from "../src/review-mode";
import {
  createToolController,
  escapeStep,
  type ConflictPort,
  type EditPort,
  type EscapeSnapshot,
  type EscapeStep,
  type GroupPort,
} from "../src/tools/tool-controller";
import { discardGroupQuestion } from "../src/tools/tool-switcher";
import { createUiRoot } from "../src/ui-root";

const RUNS = { numRuns: 200 };
/** More Escapes than the longest path to off (Arrow, Lasso, Composer, Markup, ask, discard, edit, off). */
const MAX_ESCAPES = 10;

/**
 * The design's Escape order as written, one guard per step, in order. A Composer or an open
 * Markup_Edit skips the discard-Markup and Group steps; the conflict is checked first.
 */
const ORDER: ReadonlyArray<readonly [EscapeStep, (s: EscapeSnapshot) => boolean]> = [
  ["focusConflict", (s) => s.conflictShown],
  ["cancelArrow", (s) => s.arrowInProgress],
  ["cancelLasso", (s) => s.lassoInProgress],
  ["discardMarkup", (s) => s.hasMarkup && !s.composerOpen && !s.editOpen],
  [
    "askDiscardGroup",
    (s) => s.groupSize > 0 && !s.groupDiscardAsked && !s.composerOpen && !s.editOpen,
  ],
  ["discardGroup", (s) => s.groupSize > 0 && s.groupDiscardAsked && !s.composerOpen && !s.editOpen],
  ["cancelEdit", (s) => s.editOpen],
];

function firstApplicable(s: EscapeSnapshot): EscapeStep | null {
  return ORDER.find(([, applies]) => applies(s))?.[0] ?? null;
}

/** The question is only shown while a Group exists; the controller drops it otherwise. */
const snapshotArb: fc.Arbitrary<EscapeSnapshot> = fc
  .record({
    arrowInProgress: fc.boolean(),
    lassoInProgress: fc.boolean(),
    hasMarkup: fc.boolean(),
    groupSize: fc.integer({ min: 0, max: 5 }),
    groupDiscardAsked: fc.boolean(),
    composerOpen: fc.boolean(),
    editOpen: fc.boolean(),
    conflictShown: fc.boolean(),
  })
  .map((s) => ({ ...s, groupDiscardAsked: s.groupDiscardAsked && s.groupSize > 0 }));

type ModelWorld = { readonly on: boolean; readonly s: EscapeSnapshot };

/** One Escape in the model: the step's effect, or the mvp fall-through. */
function modelEscape(world: ModelWorld): ModelWorld {
  const { s } = world;
  switch (escapeStep(s)) {
    case "focusConflict":
      return world;
    case "cancelArrow":
      return { on: true, s: { ...s, arrowInProgress: false } };
    case "cancelLasso":
      // Only the Lasso being drawn; earlier Lassos and other Markup stay (Req 3.2).
      return { on: true, s: { ...s, lassoInProgress: false } };
    case "discardMarkup":
      return { on: true, s: { ...s, hasMarkup: false } };
    case "askDiscardGroup":
      return { on: true, s: { ...s, groupDiscardAsked: true } };
    case "discardGroup":
      return { on: true, s: { ...s, groupSize: 0, groupDiscardAsked: false } };
    case "cancelEdit":
      // Cancelling a Markup_Edit discards the whole edit draft (Req 17.7).
      return { on: true, s: { ...s, editOpen: false, lassoInProgress: false, hasMarkup: false } };
    case null:
      return s.composerOpen ? { on: true, s: { ...s, composerOpen: false } } : { on: false, s };
  }
}

const hasAnyMarkup = (s: EscapeSnapshot) => s.hasMarkup || s.lassoInProgress;

describe("Property 14: Escape order (escapeStep model)", () => {
  it("one Escape performs exactly the first applicable step of the order", () => {
    fc.assert(
      fc.property(snapshotArb, (s) => {
        expect(escapeStep(s)).toBe(firstApplicable(s));
      }),
      RUNS,
    );
  });

  it("repeated Escapes reach off except while a conflict is shown, keeping Markup until its step", () => {
    fc.assert(
      fc.property(snapshotArb, (start) => {
        let world: ModelWorld = { on: true, s: start };
        for (let i = 0; i < MAX_ESCAPES && world.on; i++) {
          const step = escapeStep(world.s);
          const next = modelEscape(world);
          // Markup is discarded only by its own step, never while a Composer is open outside
          // an edit, and never while an Arrow or Lasso is still being drawn (Req 3.2, 15.10).
          if (hasAnyMarkup(world.s) && !hasAnyMarkup(next.s)) {
            expect(["cancelLasso", "discardMarkup", "cancelEdit"]).toContain(step);
          }
          if (step === "discardMarkup") {
            expect(
              world.s.composerOpen ||
                world.s.editOpen ||
                world.s.arrowInProgress ||
                world.s.lassoInProgress,
            ).toBe(false);
          }
          // A Group is discarded only after its question was shown, and only after the Markup.
          if (step === "discardGroup") expect(world.s.groupDiscardAsked).toBe(true);
          if (step === "askDiscardGroup" || step === "discardGroup") {
            expect(hasAnyMarkup(world.s)).toBe(false);
          }
          world = next;
        }
        if (start.conflictShown) {
          expect(world).toEqual({ on: true, s: start });
        } else {
          expect(world.on).toBe(false);
        }
      }),
      RUNS,
    );
  });
});

type Scenario = {
  readonly mode: "select" | "editMarkup";
  readonly tool: "area" | "arrow";
  readonly strokes: number;
  readonly arrows: number;
  readonly active: "none" | "lasso" | "arrow";
  readonly groupSize: number;
  readonly composer: boolean;
  readonly conflict: boolean;
  /** Escapes pressed while the conflict is shown, before it is resolved. */
  readonly conflictEscapes: number;
};

const scenarioArb: fc.Arbitrary<Scenario> = fc.record({
  mode: fc.constantFrom("select" as const, "editMarkup" as const),
  tool: fc.constantFrom("area" as const, "arrow" as const),
  strokes: fc.integer({ min: 0, max: 2 }),
  arrows: fc.integer({ min: 0, max: 2 }),
  active: fc.constantFrom("none" as const, "lasso" as const, "arrow" as const),
  groupSize: fc.integer({ min: 0, max: 3 }),
  composer: fc.boolean(),
  conflict: fc.boolean(),
  conflictEscapes: fc.integer({ min: 1, max: 4 }),
});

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

function escape(): void {
  document.body.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      composed: true,
      cancelable: true,
    }),
  );
}

/** Builds the scenario with the real controllers and runs `body`, then tears everything down. */
function withScenario(sc: Scenario, body: (w: ReturnType<typeof build>) => void): void {
  const w = build(sc);
  try {
    body(w);
  } finally {
    w.reviewMode.destroy();
    w.tools.destroy();
    w.composer.destroy();
    w.ui.remove();
    document.body.replaceChildren();
  }
}

function build(sc: Scenario) {
  const ui = createUiRoot(document);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const draft = createMarkupDraft((el) => el.getBoundingClientRect());
  const composer = createComposer({
    ui,
    api: { createFeedback: () => new Promise(() => {}) },
    onCreated: () => {},
  });

  const ports = {
    groupSize: sc.groupSize,
    editOpen: sc.mode === "editMarkup",
    conflictShown: sc.conflict,
    conflictFocus: 0,
    editCancels: 0,
  };
  const group: GroupPort = {
    get size() {
      return ports.groupSize;
    },
    clear: () => void (ports.groupSize = 0),
  };
  const edit: EditPort = {
    get isOpen() {
      return ports.editOpen;
    },
    // The MarkupEditFlow contract: discard the edit draft, send no request (Req 17.7).
    cancel: () => {
      ports.editCancels++;
      ports.editOpen = false;
      draft.cancelStroke();
      draft.reset();
    },
  };
  const conflict: ConflictPort = {
    get isShown() {
      return ports.conflictShown;
    },
    focus: () => void ports.conflictFocus++,
  };

  const tools = createToolController({
    ui,
    draft,
    group,
    edit,
    conflict,
    isComposerOpen: () => composer.isOpen,
  });
  const reviewMode = createReviewModeController({
    ui,
    hooks: {
      onKeydown: (event) => tools.onKeydown(event),
      onEscape: () => tools.onEscape(),
      isComposerOpen: () => composer.isOpen,
      closeComposer: () => composer.close(),
    },
    onChange: (state) => tools.setMode(state),
  });

  if (sc.mode === "select") reviewMode.enable();
  else reviewMode.startEdit("f-1");
  expect(tools.setTool(sc.tool)).toBe(true);
  for (let i = 0; i < sc.strokes; i++) {
    draft.addStroke({ host, points: [0, 0, 40 + i, 40], brush: 24, layers: [FLOW] });
  }
  for (let i = 0; i < sc.arrows; i++) {
    draft.addArrow({ host, sx: 0, sy: i * 30, ex: 60, ey: i * 30, layers: [FLOW] });
  }
  if (sc.active === "lasso") draft.beginStroke(host, 5, 5, FLOW);
  if (sc.active === "arrow") draft.beginArrow(host, 5, 5, FLOW);
  if (sc.composer) composer.open(host, ANCHOR);
  tools.refresh();

  return { ui, host, draft, composer, tools, reviewMode, ports };
}

type Observed = {
  readonly snapshot: EscapeSnapshot;
  readonly mode: string;
  readonly tool: string;
  readonly strokes: number;
  readonly arrows: number;
  readonly composerOpen: boolean;
  readonly groupSize: number;
  /** The switcher shows "Discard N grouped items?". */
  readonly groupQuestionShown: boolean;
};

function observe(w: ReturnType<typeof build>): Observed {
  return {
    snapshot: w.tools.escapeSnapshot(),
    mode: w.reviewMode.state.kind,
    tool: w.tools.state.tool,
    strokes: w.draft.strokes().length,
    arrows: w.draft.arrows().length,
    composerOpen: w.composer.isOpen,
    groupSize: w.ports.groupSize,
    groupQuestionShown:
      w.ports.groupSize > 0 &&
      (w.tools.switcher.element.textContent ?? "").includes(
        discardGroupQuestion(w.ports.groupSize),
      ),
  };
}

/** Asserts that one Escape did exactly `step` and nothing an earlier or later step does. */
function expectStepEffect(step: EscapeStep | null, before: Observed, after: Observed): void {
  const keptDraft = () => {
    expect(after.strokes).toBe(before.strokes);
    expect(after.arrows).toBe(before.arrows);
  };
  switch (step) {
    case "focusConflict":
      expect(after).toEqual(before);
      return;
    case "cancelArrow":
      // Req 15.10: that Arrow only; earlier Markup, the Composer and the Group stay.
      expect(after.snapshot.arrowInProgress).toBe(false);
      keptDraft();
      expect(after.snapshot.lassoInProgress).toBe(before.snapshot.lassoInProgress);
      expect(after.composerOpen).toBe(before.composerOpen);
      expect(after.groupSize).toBe(before.groupSize);
      expect(after.mode).toBe(before.mode);
      return;
    case "cancelLasso":
      // Req 3.2: that Lasso only; earlier Lassos, Arrows, the Composer and the Group stay.
      expect(after.snapshot.lassoInProgress).toBe(false);
      keptDraft();
      expect(after.snapshot.arrowInProgress).toBe(before.snapshot.arrowInProgress);
      expect(after.composerOpen).toBe(before.composerOpen);
      expect(after.groupSize).toBe(before.groupSize);
      expect(after.tool).toBe(before.tool);
      expect(after.mode).toBe(before.mode);
      return;
    case "discardMarkup":
      // Req 2.10: discard the Markup and stay in the tool; the Group is a later step.
      expect(after.snapshot.hasMarkup).toBe(false);
      expect(after.snapshot.lassoInProgress).toBe(false);
      expect(after.tool).toBe(before.tool);
      expect(after.mode).toBe(before.mode);
      expect(after.groupSize).toBe(before.groupSize);
      return;
    case "askDiscardGroup":
      expect(after.groupSize).toBe(before.groupSize);
      expect(after.snapshot.groupDiscardAsked).toBe(true);
      expect(after.groupQuestionShown).toBe(true);
      expect(after.mode).toBe(before.mode);
      keptDraft();
      return;
    case "discardGroup":
      expect(after.groupSize).toBe(0);
      expect(after.snapshot.groupDiscardAsked).toBe(false);
      expect(after.mode).toBe(before.mode);
      keptDraft();
      return;
    case "cancelEdit":
      // Req 17.7: the edit draft is discarded and Review_Mode stays on for this Escape.
      expect(after.snapshot.editOpen).toBe(false);
      expect(after.snapshot.hasMarkup).toBe(false);
      expect(after.mode).toBe(before.mode);
      expect(after.composerOpen).toBe(before.composerOpen);
      return;
    case null:
      if (before.composerOpen) {
        // mvp: Escape closes the Composer first and keeps the Markup behind it.
        expect(after.composerOpen).toBe(false);
        expect(after.mode).toBe(before.mode);
        keptDraft();
        expect(after.groupSize).toBe(before.groupSize);
      } else {
        expect(after.mode).toBe("off");
      }
      return;
  }
}

describe("Property 14: Escape order (ToolController with ReviewModeController)", () => {
  it("each Escape runs the first applicable step and repeated Escapes reach off", () => {
    fc.assert(
      fc.property(scenarioArb, (sc) => {
        withScenario(sc, (w) => {
          const start = observe(w);
          expect(start.mode).toBe(sc.mode);

          if (sc.conflict) {
            // The dialog stays and gets focus; nothing behind it changes (Req 17.7, design).
            for (let i = 0; i < sc.conflictEscapes; i++) escape();
            expect(w.ports.conflictFocus).toBe(sc.conflictEscapes);
            expect(observe(w)).toEqual(start);
            w.ports.conflictShown = false;
          }

          let presses = 0;
          while (w.reviewMode.state.kind !== "off" && presses < MAX_ESCAPES) {
            const before = observe(w);
            const step = escapeStep(before.snapshot);
            expect(step).toBe(firstApplicable(before.snapshot));
            escape();
            presses++;
            expectStepEffect(step, before, observe(w));
          }
          expect(w.reviewMode.state.kind).toBe("off");
          expect(w.ports.editCancels).toBe(sc.mode === "editMarkup" ? 1 : 0);
        });
      }),
      RUNS,
    );
  });
});
