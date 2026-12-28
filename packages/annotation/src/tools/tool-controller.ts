// ToolController: the active Selection_Tool, and the Group toggle while
// Review_Mode is on (annotation-tools Req 1, 2.4, 2.10, 13.3, 15.5, 15.10, 16.1).
//
// The controller adds no listener to `document` or `window`. Keys arrive through the
// ReviewModeController hooks: `onKeydown` for shortcuts and `onEscape` for the Escape order.
// Review_Mode transitions arrive through `setMode`, which the integration calls from the
// ReviewModeController `onChange`. The only listeners it owns are the ToolSwitcher's, on
// shadow-internal elements (Req 1.3, 12.2).
//
// Later components plug in through narrow ports, all optional:
// - `surface`: the PaintSurface (task 5.6), mounted only for the Area_Tool and Arrow_Tool;
// - `layer`: the PaintLayer (task 5.7), redrawn after controller-made draft changes;
// - `group`: the GroupDraft (task 9.1);
// - `edit` and `conflict`: the MarkupEditFlow and ConflictDialog (tasks 9.3, 9.4);
// - `onDone`: the AreaBuilder and Group Done flow (tasks 6.9, 9.1);
// - `isKeyboardSelectionActive`: keyboard Markup (task 5.8), which owns Enter while active.
import { MAX_LASSOS, type LassoResult, type MarkupDraft } from "../paint/markup-draft";
import type { ReviewModeState } from "../review-mode";
import { COMPOSER_CLASS } from "../styles";
import type { UiRoot } from "../ui-root";
import {
  countsText,
  escapeStep,
  groupOffered,
  INITIAL_TOOL_STATE,
  isPaintingTool,
  offeredTools,
  shortcutAction,
  TOOL_LABELS,
  type EscapeSnapshot,
  type EscapeStep,
  type PaintingTool,
  type SelectionTool,
  type ShortcutAction,
  type ToolState,
} from "./tool-model";
import { createToolSwitcher, discardGroupQuestion, type ToolSwitcher } from "./tool-switcher";

export * from "./tool-model";

/** The PaintSurface as the controller sees it. */
export interface SurfacePort {
  /** Mounts the surface for `tool`, or switches the mounted surface to `tool`. */
  mount(tool: PaintingTool): void;
  /** Removes the surface and its listeners. No-op while unmounted. */
  unmount(): void;
  /** Drops the Lasso or Arrow in progress without adding it. */
  cancelGesture?(): void;
  destroy?(): void;
}

/** The PaintLayer as the controller sees it. */
export interface LayerPort {
  /** Draws the draft again after the controller changed it (undo, clear, delete, Escape). */
  redraw(): void;
  /** Removes everything drawn (Review_Mode off). */
  clear(): void;
  destroy?(): void;
}

/** The draft Group as the controller sees it. */
export interface GroupPort {
  readonly size: number;
  clear(): void;
}

export interface EditPort {
  readonly isOpen: boolean;
  /** Discards the Markup_Edit draft without a request (Req 17.7). */
  cancel(): void;
}

export interface ConflictPort {
  readonly isShown: boolean;
  focus(): void;
}

/** The "Hide areas" setting, owned and persisted by the AreaHighlightRenderer (Req 7.7). */
export interface AreasPort {
  readonly hidden: boolean;
  setHidden(hidden: boolean): void;
}

export type DoneContext = {
  readonly tool: SelectionTool;
  readonly group: boolean;
  readonly mode: ReviewModeState;
};

export interface ToolControllerOptions {
  ui: UiRoot;
  /** The one MarkupDraft, kept across tool switches (Req 1.8). */
  draft: MarkupDraft;
  surface?: SurfacePort;
  layer?: LayerPort;
  group?: GroupPort;
  edit?: EditPort;
  conflict?: ConflictPort;
  areas?: AreasPort;
  isComposerOpen?: () => boolean;
  /** Whether reattach mode for this Feedback may offer the painting tools (Req 1.6, 10.1). */
  canRepaint?: (feedbackId: string) => boolean;
  /** Runs on Done. A returned string is announced as the Done result (Req 13.3). */
  onDone?: (ctx: DoneContext) => string | void;
  isKeyboardSelectionActive?: () => boolean;
  /** Shows a message inside the Pinpoint_UI_Root (Req 2.3, 2.4). */
  notify?: (text: string, tone: "info" | "error") => void;
  /** Called after each change of tool or Group toggle. */
  onChange?: (state: ToolState) => void;
}

export interface ToolController {
  readonly state: ToolState;
  readonly mode: ReviewModeState;
  /** True while Review_Mode is on. */
  readonly active: boolean;
  readonly offeredTools: readonly SelectionTool[];
  /** The Arrow chosen in the MarkupPanel for Delete, by index. */
  readonly selectedArrow: number | null;
  readonly switcher: ToolSwitcher;

  /** Follows a Review_Mode transition. Call from the ReviewModeController `onChange`. */
  setMode(mode: ReviewModeState): void;
  /** Activates an offered tool, keeping the draft and any open Composer (Req 1.3, 1.4, 1.8). */
  setTool(tool: SelectionTool): boolean;
  setGroup(on: boolean): boolean;
  undo(): boolean;
  clear(): boolean;
  deleteArrow(index: number): boolean;
  /** Selects an Arrow for Delete; selecting the selected Arrow again deselects it. */
  selectArrow(index: number | null): void;
  done(): boolean;
  setAreasHidden(hidden: boolean): void;
  announce(text: string): void;
  /** Re-renders and announces the counts after the PaintSurface or keyboard Markup changed the draft. */
  markupChanged(): void;
  /** Reports a Lasso result from the PaintSurface: notices for degenerate Lassos and the limit, and the Lasso count announcement. */
  lassoEnded(result: LassoResult): void;
  /** Re-renders after a port's state changed (for example the GroupDraft). */
  refresh(): void;

  /** ReviewModeHooks.onKeydown: shortcuts. Returns true when it consumed the key. */
  onKeydown(event: KeyboardEvent): boolean;
  /** ReviewModeHooks.onEscape: the Escape order. Returns true when a step ran. */
  onEscape(): boolean;
  /** The Escape order input, for tests and diagnostics. */
  escapeSnapshot(): EscapeSnapshot;

  /** Removes the switcher, surface and layer and refuses further work. Idempotent. */
  destroy(): void;
}

const OFF: ReviewModeState = { kind: "off" };

/** Input types that take text; other inputs (radio, checkbox, buttons) are not editable. */
const NON_TEXT_INPUTS = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

const INTERACTIVE_SELECTOR =
  'a[href], button, input, select, textarea, summary, [role="button"], [role="link"], [role="radio"]';

function isEditable(node: Element): boolean {
  const tag = node.tagName.toLowerCase();
  if (tag === "textarea" || tag === "select") return true;
  if (tag === "input") return !NON_TEXT_INPUTS.has((node as HTMLInputElement).type.toLowerCase());
  return node.closest('[contenteditable]:not([contenteditable="false"])') !== null;
}

function block(event: Event): void {
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation();
}

export function createToolController(options: ToolControllerOptions): ToolController {
  const { ui, draft, surface, layer, group, edit, conflict, areas } = options;
  const isComposerOpen = options.isComposerOpen ?? (() => false);
  const canRepaint = options.canRepaint ?? (() => false);

  let mode: ReviewModeState = OFF;
  let state: ToolState = INITIAL_TOOL_STATE;
  let mounted: PaintingTool | null = null;
  let selectedArrow: number | null = null;
  let groupAsked = false;
  let localAreasHidden = false;
  let destroyed = false;

  const isOn = () => !destroyed && mode.kind !== "off";
  const offered = () => offeredTools(mode, canRepaint);
  const groupSize = () => group?.size ?? 0;
  const areasHidden = () => areas?.hidden ?? localAreasHidden;

  const switcher = createToolSwitcher(ui, {
    setTool: (tool) => void controller.setTool(tool),
    toggleGroup: () => void controller.setGroup(!state.group),
    undo: () => void controller.undo(),
    clear: () => void controller.clear(),
    done: () => void controller.done(),
    toggleAreas: () => controller.setAreasHidden(!areasHidden()),
    selectArrow: (index) => controller.selectArrow(index),
    deleteArrow: (index) => void controller.deleteArrow(index),
    discardGroup: () => discardGroup(),
    keepGroup: () => {
      groupAsked = false;
      render();
      switcher.announce("Grouped items kept.");
    },
  });

  function render(): void {
    if (destroyed) return;
    const on = isOn();
    if (groupAsked && groupSize() === 0) groupAsked = false;
    const arrowCount = draft.arrows().length;
    if (selectedArrow !== null && selectedArrow >= arrowCount) selectedArrow = null;
    const painting = isPaintingTool(state.tool);
    switcher.render({
      visible: on,
      tools: offered(),
      tool: state.tool,
      groupOffered: on && groupOffered(mode),
      group: state.group,
      markupOffered: painting,
      canUndo: draft.canUndo(),
      canClear: !draft.isEmpty(),
      doneOffered: painting || groupSize() > 0,
      areasHidden: areasHidden(),
      arrowCount,
      selectedArrow,
      groupPrompt: groupAsked ? groupSize() : null,
    });
  }

  function setState(next: ToolState): void {
    state = next;
    options.onChange?.(state);
  }

  /** Mounts, switches or unmounts the PaintSurface to match the active tool. */
  function syncSurface(): void {
    const want = isOn() && isPaintingTool(state.tool) ? state.tool : null;
    if (want === mounted) return;
    if (want === null) surface?.unmount();
    else surface?.mount(want);
    mounted = want;
  }

  function draftChanged(announcement: string): void {
    layer?.redraw();
    render();
    const counts = countsText(draft.strokes().length, draft.arrows().length);
    switcher.announce(announcement === "" ? counts : `${announcement} ${counts}`);
  }

  function discardDraft(): void {
    draft.cancelStroke();
    draft.cancelArrow();
    draft.reset();
    selectedArrow = null;
  }

  function discardGroup(): void {
    groupAsked = false;
    group?.clear();
    render();
    switcher.announce("Grouped items discarded.");
  }

  /** Review_Mode off: remove everything the tools showed (Req 1.7, 12.2). */
  function teardown(): void {
    surface?.unmount();
    mounted = null;
    discardDraft();
    group?.clear();
    layer?.clear();
    groupAsked = false;
    state = INITIAL_TOOL_STATE;
    switcher.clearAnnouncement();
    render();
  }

  function runShortcut(action: ShortcutAction, deep: Element | null): boolean {
    switch (action.kind) {
      case "tool":
        return offered().includes(action.tool) && controller.setTool(action.tool);
      case "group":
        return controller.setGroup(!state.group);
      case "undo":
        return controller.undo();
      case "clear":
        return controller.clear();
      case "deleteArrow":
        return selectedArrow !== null && controller.deleteArrow(selectedArrow);
      case "done":
        // Enter on a control activates the control; keyboard Markup owns Enter while active.
        if (deep !== null && deep.closest(INTERACTIVE_SELECTOR) !== null) return false;
        if (options.isKeyboardSelectionActive?.() === true) return false;
        return controller.done();
    }
  }

  /** The focused element behind a retargeted event: closed shadow roots retarget to the host. */
  function deepTarget(event: Event): Element | null {
    const target = event.target as Node | null;
    if (target === ui.host) return ui.shadow.activeElement ?? ui.host;
    return target !== null && target.nodeType === 1 ? (target as Element) : null;
  }

  function runStep(step: EscapeStep): void {
    switch (step) {
      case "focusConflict":
        conflict?.focus();
        return;
      case "cancelArrow":
        draft.cancelArrow();
        layer?.redraw();
        render();
        switcher.announce("Arrow cancelled.");
        return;
      case "cancelLasso":
        surface?.cancelGesture?.();
        draft.cancelStroke();
        layer?.redraw();
        render();
        switcher.announce(
          `Lasso cancelled. ${countsText(draft.strokes().length, draft.arrows().length)}`,
        );
        return;
      case "discardMarkup":
        discardDraft();
        draftChanged("Markup discarded.");
        return;
      case "askDiscardGroup":
        groupAsked = true;
        render();
        switcher.announce(
          `${discardGroupQuestion(groupSize())} Press Escape again or choose Discard.`,
        );
        return;
      case "discardGroup":
        discardGroup();
        return;
      case "cancelEdit":
        edit?.cancel();
        return;
    }
  }

  const controller: ToolController = {
    get state() {
      return state;
    },
    get mode() {
      return mode;
    },
    get active() {
      return isOn();
    },
    get offeredTools() {
      return offered();
    },
    get selectedArrow() {
      return selectedArrow;
    },
    switcher,

    setMode(next) {
      if (destroyed) return;
      const previous = mode;
      mode = next;
      if (next.kind === "off") {
        if (previous.kind !== "off") teardown();
        return;
      }
      if (previous.kind === "off") setState(INITIAL_TOOL_STATE);
      if (next.kind === "reattach") {
        // A reattachment is one selection for an existing Feedback: no Group, and Markup
        // painted for a new Feedback does not carry over (Req 1.6, 10.1).
        const sameTarget = previous.kind === "reattach" && previous.feedbackId === next.feedbackId;
        if (!sameTarget) {
          discardDraft();
          group?.clear();
          layer?.redraw();
        }
        if (state.group) setState({ ...state, group: false });
      }
      if (!offered().includes(state.tool)) setState({ ...state, tool: "element" });
      syncSurface();
      render();
    },

    setTool(tool) {
      if (!isOn() || !offered().includes(tool)) return false;
      if (state.tool !== tool) {
        // The draft, the Group and any open Composer stay as they are (Req 1.4, 1.8).
        setState({ ...state, tool });
        syncSurface();
        render();
      }
      switcher.announce(`${TOOL_LABELS[tool]} tool.`);
      return true;
    },

    setGroup(on) {
      if (!isOn() || !groupOffered(mode)) return false;
      if (state.group !== on) {
        setState({ ...state, group: on });
        render();
      }
      switcher.announce(on ? "Group on." : "Group off.");
      return true;
    },

    undo() {
      if (!isOn() || !draft.undo()) return false;
      draftChanged("Undone.");
      return true;
    },

    clear() {
      if (!isOn() || !draft.clear()) return false;
      selectedArrow = null;
      draftChanged("Markup cleared.");
      return true;
    },

    deleteArrow(index) {
      if (!isOn() || !draft.deleteArrow(index)) return false;
      selectedArrow = null;
      draftChanged(`Arrow ${index + 1} deleted.`);
      return true;
    },

    selectArrow(index) {
      if (!isOn()) return;
      const count = draft.arrows().length;
      const next =
        index === null || index === selectedArrow || !(index >= 0 && index < count) ? null : index;
      selectedArrow = next;
      layer?.redraw();
      render();
      switcher.announce(
        next === null
          ? "No arrow selected."
          : `Arrow ${next + 1} selected. Press Delete to remove it.`,
      );
    },

    done() {
      if (!isOn() || isComposerOpen()) return false;
      if (!isPaintingTool(state.tool) && groupSize() === 0) return false;
      const result = options.onDone?.({ tool: state.tool, group: state.group, mode });
      render();
      if (typeof result === "string" && result !== "") switcher.announce(result);
      return true;
    },

    setAreasHidden(hidden) {
      if (destroyed) return;
      if (areas !== undefined) areas.setHidden(hidden);
      else localAreasHidden = hidden;
      render();
      switcher.announce(hidden ? "Areas hidden." : "Areas shown.");
    },

    announce(text) {
      if (!destroyed) switcher.announce(text);
    },

    markupChanged() {
      if (!isOn()) return;
      draftChanged("");
    },

    lassoEnded(result) {
      if (!isOn()) return;
      switch (result.kind) {
        case "accepted": {
          const n = draft.strokes().length;
          switcher.announce(`Lasso added. ${n} ${n === 1 ? "lasso" : "lassos"}.`);
          return;
        }
        case "degenerate":
          options.notify?.("Draw a closed loop around the area.", "error");
          return;
        case "limit_reached":
          options.notify?.(
            `Limit of ${MAX_LASSOS} lassos reached. Undo a lasso to add more.`,
            "error",
          );
          return;
        default:
          return;
      }
    },

    refresh() {
      render();
    },

    onKeydown(event) {
      if (!isOn() || event.key === "Escape") return false;
      const action = shortcutAction(event);
      if (action === null) return false;
      // Typing in host page fields, Pinpoint fields and the Composer is never a shortcut.
      const deep = deepTarget(event);
      if (deep !== null && (isEditable(deep) || deep.closest(`.${COMPOSER_CLASS}`) !== null)) {
        return false;
      }
      if (!runShortcut(action, deep)) return false;
      block(event);
      return true;
    },

    onEscape() {
      if (!isOn()) return false;
      const step = escapeStep(controller.escapeSnapshot());
      if (step === null) return false;
      runStep(step);
      return true;
    },

    escapeSnapshot() {
      return {
        arrowInProgress: draft.activeArrow() !== null,
        lassoInProgress: draft.activeStroke() !== null,
        hasMarkup: !draft.isEmpty(),
        groupSize: groupSize(),
        groupDiscardAsked: groupAsked,
        composerOpen: isComposerOpen(),
        editOpen: edit?.isOpen === true,
        conflictShown: conflict?.isShown === true,
      };
    },

    destroy() {
      if (destroyed) return;
      const wasOn = mode.kind !== "off";
      mode = OFF;
      if (wasOn) teardown();
      destroyed = true;
      switcher.destroy();
      surface?.destroy?.();
      layer?.destroy?.();
    },
  };

  render();
  return controller;
}
