// Pure parts of the ToolController: tool and Brush_Size values, the tools offered per
// Review_Mode state, the keyboard shortcut table and the Escape order. No DOM access, so model
// tests can drive them directly (annotation-tools Properties 13 and 14).
import type { ReviewModeState } from "../review-mode";

export const SELECTION_TOOLS = ["element", "area", "arrow"] as const;
export type SelectionTool = (typeof SELECTION_TOOLS)[number];
/** The Selection_Tools that mount the PaintSurface. */
export type PaintingTool = Exclude<SelectionTool, "element">;

/** Brush_Size presets in CSS px (Req 2.4, assumed). */
export const BRUSH_SIZES = [8, 24, 48] as const;
export type BrushSize = (typeof BRUSH_SIZES)[number];
export const DEFAULT_BRUSH: BrushSize = 24;

export type ToolState = {
  readonly tool: SelectionTool;
  readonly group: boolean;
  readonly brush: BrushSize;
};

/** The state on every Review_Mode enable (Req 1.2, 2.4, 16.1). */
export const INITIAL_TOOL_STATE: ToolState = {
  tool: "element",
  group: false,
  brush: DEFAULT_BRUSH,
};

export const TOOL_LABELS: Readonly<Record<SelectionTool, string>> = {
  element: "Select element",
  area: "Paint area",
  arrow: "Draw arrow",
};

/** Shortcut letters (assumed defaults), as `aria-keyshortcuts` values. */
export const TOOL_SHORTCUTS: Readonly<Record<SelectionTool, string>> = {
  element: "V",
  area: "B",
  arrow: "A",
};

export function isPaintingTool(tool: SelectionTool): tool is PaintingTool {
  return tool !== "element";
}

/** The next smaller (`-1`) or larger (`1`) preset, clamped at the ends. */
export function stepBrush(brush: BrushSize, direction: -1 | 1): BrushSize {
  const i = BRUSH_SIZES.indexOf(brush);
  const next = Math.min(Math.max(i + direction, 0), BRUSH_SIZES.length - 1);
  return BRUSH_SIZES[next]!;
}

/**
 * Selection_Tools offered in a Review_Mode state (Req 1.6). Reattach mode offers the
 * Element_Tool, plus the painting tools when `canRepaint(feedbackId)` holds: the Feedback has
 * an Area, `api.patchMarkup` exists and the User may change Markup (Req 10.1, gap 2).
 */
export function offeredTools(
  mode: ReviewModeState,
  canRepaint: (feedbackId: string) => boolean,
): readonly SelectionTool[] {
  switch (mode.kind) {
    case "off":
      return [];
    case "reattach":
      return canRepaint(mode.feedbackId) ? SELECTION_TOOLS : ["element"];
    default:
      return SELECTION_TOOLS;
  }
}

/** The Group toggle is a Selection_Tool companion, not offered while reattaching one item. */
export function groupOffered(mode: ReviewModeState): boolean {
  return mode.kind === "select" || mode.kind === "editMarkup";
}

export type ShortcutAction =
  | { readonly kind: "tool"; readonly tool: SelectionTool }
  | { readonly kind: "group" }
  | { readonly kind: "brush"; readonly direction: -1 | 1 }
  | { readonly kind: "done" }
  | { readonly kind: "undo" }
  | { readonly kind: "deleteArrow" }
  | { readonly kind: "clear" };

export type KeyLike = Pick<
  KeyboardEvent,
  "key" | "ctrlKey" | "altKey" | "metaKey" | "shiftKey" | "isComposing"
>;

/**
 * Maps a key to its shortcut (design, ToolController). Letters and brackets apply only without
 * Ctrl, Alt and Meta; undo is Ctrl+Z or Cmd+Z. Editable targets and the Composer are checked by
 * the controller, which knows the focused element.
 */
export function shortcutAction(event: KeyLike): ShortcutAction | null {
  if (event.isComposing) return null;
  const { key, ctrlKey, altKey, metaKey, shiftKey } = event;
  if (altKey) return null;
  if (ctrlKey || metaKey) {
    if (ctrlKey && metaKey) return null;
    return !shiftKey && key.toLowerCase() === "z" ? { kind: "undo" } : null;
  }
  switch (key) {
    case "Delete":
      return shiftKey ? { kind: "clear" } : { kind: "deleteArrow" };
    case "Enter":
      return shiftKey ? null : { kind: "done" };
    case "[":
      return { kind: "brush", direction: -1 };
    case "]":
      return { kind: "brush", direction: 1 };
  }
  switch (key.toLowerCase()) {
    case "v":
      return { kind: "tool", tool: "element" };
    case "b":
      return { kind: "tool", tool: "area" };
    case "a":
      return { kind: "tool", tool: "arrow" };
    case "g":
      return { kind: "group" };
  }
  return null;
}

/** What the controller sees when Escape is pressed. */
export type EscapeSnapshot = {
  readonly arrowInProgress: boolean;
  readonly strokeInProgress: boolean;
  /** The draft has a Stroke, an Arrow or a base shape. */
  readonly hasMarkup: boolean;
  readonly groupSize: number;
  /** The "Discard N grouped items?" prompt is shown. */
  readonly groupDiscardAsked: boolean;
  readonly composerOpen: boolean;
  readonly editOpen: boolean;
  readonly conflictShown: boolean;
};

export type EscapeStep =
  | "focusConflict"
  | "cancelArrow"
  | "discardMarkup"
  | "askDiscardGroup"
  | "discardGroup"
  | "cancelEdit";

/**
 * The first applicable step of the Escape order, or null when Escape falls through to the mvp
 * behavior (close the Composer, then turn Review_Mode off). Req 2.10, 15.10, 17.7, gap 9.
 *
 * 1. An Arrow is being drawn: cancel that Arrow only.
 * 2. A Stroke is in progress or unsubmitted Markup exists, no Composer and no Markup_Edit is
 *    open: discard the Markup and stay in the tool. In a Markup_Edit, step 4 discards the
 *    whole draft instead, so the stored Markup is never half-discarded.
 * 3. A draft Group exists and no Composer or Markup_Edit is open: ask to discard it. With the
 *    question shown, Escape again discards it, so repeated Escapes reach Review_Mode off.
 * 4. A Markup_Edit is open: cancel it.
 * 5. A Markup_Conflict is shown: keep the dialog and move focus to it. The dialog is modal, so
 *    this step is checked first: no other step may discard Markup behind it.
 */
export function escapeStep(s: EscapeSnapshot): EscapeStep | null {
  if (s.conflictShown) return "focusConflict";
  if (s.arrowInProgress) return "cancelArrow";
  const free = !s.composerOpen && !s.editOpen;
  if (free && (s.strokeInProgress || s.hasMarkup)) return "discardMarkup";
  if (free && s.groupSize > 0) return s.groupDiscardAsked ? "discardGroup" : "askDiscardGroup";
  if (s.editOpen) return "cancelEdit";
  return null;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Live-region count text (Req 13.3). */
export function countsText(strokes: number, arrows: number): string {
  return `${plural(strokes, "stroke", "strokes")}, ${plural(arrows, "arrow", "arrows")}.`;
}
