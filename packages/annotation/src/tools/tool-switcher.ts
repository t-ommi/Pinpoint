// ToolSwitcher and MarkupPanel: the tool bar shown inside the Pinpoint_UI_Root while Review_Mode
// is on (annotation-tools Req 1.1, 1.5, 2.4, 13.3, 15.5, 16.1).
//
// The switcher only draws a view and reports user actions. The ToolController owns the state,
// decides what is offered and calls `render` after each change.
//
// Every control is a native element reachable with Tab and named by its text or a `<label>`.
// Toggles expose their state with `aria-pressed`, Brush_Size is a native radio group, and the
// design-token focus ring comes from the stylesheet. All listeners sit on shadow-internal
// elements and share one AbortController, so `destroy` removes them in one call (Req 12.2).
// Text reaches the DOM through `textContent` only.
import { el } from "../dom";
import {
  ARROW_LIST_CLASS,
  BRUSH_GROUP_CLASS,
  GROUP_SLOT_CLASS,
  INTERACTIVE_CLASS,
  MARKUP_PANEL_CLASS,
  TOOLBAR_CLASS,
  TOOLBAR_PROMPT_CLASS,
  TOOLBAR_ROW_CLASS,
  VISUALLY_HIDDEN_CLASS,
} from "../styles";
import type { UiRoot } from "../ui-root";
import {
  BRUSH_SIZES,
  SELECTION_TOOLS,
  TOOL_LABELS,
  TOOL_SHORTCUTS,
  type BrushSize,
  type SelectionTool,
} from "./tool-model";

/** Everything the switcher shows. Built by the ToolController. */
export type SwitcherView = {
  readonly visible: boolean;
  /** Selection_Tools offered in the current Review_Mode state (Req 1.6). */
  readonly tools: readonly SelectionTool[];
  readonly tool: SelectionTool;
  readonly groupOffered: boolean;
  readonly group: boolean;
  /** The Brush_Size radio group, shown for the Area_Tool. */
  readonly brushOffered: boolean;
  readonly brush: BrushSize;
  /** Undo, Clear and "Hide areas", shown for the Area_Tool and Arrow_Tool. */
  readonly markupOffered: boolean;
  readonly canUndo: boolean;
  readonly canClear: boolean;
  readonly doneOffered: boolean;
  readonly areasHidden: boolean;
  readonly arrowCount: number;
  readonly selectedArrow: number | null;
  /** Number of grouped items in the "Discard N grouped items?" prompt, or null (gap 9). */
  readonly groupPrompt: number | null;
};

export interface ToolSwitcherActions {
  setTool(tool: SelectionTool): void;
  toggleGroup(): void;
  setBrush(brush: BrushSize): void;
  undo(): void;
  clear(): void;
  done(): void;
  toggleAreas(): void;
  selectArrow(index: number): void;
  deleteArrow(index: number): void;
  discardGroup(): void;
  keepGroup(): void;
}

export interface ToolSwitcher {
  /** The fixed container with the MarkupPanel and the tool row. */
  readonly element: HTMLElement;
  /** Container the GroupList (task 9.1) renders into, inside the MarkupPanel. */
  readonly groupSlot: HTMLElement;
  /** Polite live region for tool changes, counts and Done results (Req 13.3). */
  readonly liveRegion: HTMLElement;
  render(view: SwitcherView): void;
  /** Announces `text` in the live region; the same text twice is announced twice. */
  announce(text: string): void;
  /** Hides the live region text without announcing anything. */
  clearAnnouncement(): void;
  /** Removes every element and listener. Idempotent. */
  destroy(): void;
}

const BUTTON = { type: "button" } as const;

export function createToolSwitcher(ui: UiRoot, actions: ToolSwitcherActions): ToolSwitcher {
  const doc = ui.doc;
  const ac = new AbortController();
  const signal = ac.signal;

  const toolButtons = new Map<SelectionTool, HTMLButtonElement>();
  for (const tool of SELECTION_TOOLS) {
    toolButtons.set(
      tool,
      el(doc, "button", {
        text: TOOL_LABELS[tool],
        attrs: {
          ...BUTTON,
          "data-tool": tool,
          "aria-pressed": "false",
          "aria-keyshortcuts": TOOL_SHORTCUTS[tool],
        },
      }),
    );
  }
  const groupButton = el(doc, "button", {
    text: "Group",
    attrs: { ...BUTTON, "data-action": "group", "aria-pressed": "false", "aria-keyshortcuts": "G" },
  });

  const radios = new Map<BrushSize, HTMLInputElement>();
  const brushGroup = el(
    doc,
    "div",
    { className: BRUSH_GROUP_CLASS, attrs: { role: "radiogroup", "aria-label": "Brush size" } },
    BRUSH_SIZES.map((size) => {
      const id = `pp-brush-${size}`;
      const input = el(doc, "input", {
        attrs: { type: "radio", id, name: "pp-brush", value: String(size) },
      });
      radios.set(size, input);
      return el(doc, "label", { attrs: { for: id } }, [input, doc.createTextNode(`${size} px`)]);
    }),
  );

  const undoButton = el(doc, "button", {
    text: "Undo",
    attrs: { ...BUTTON, "data-action": "undo", "aria-keyshortcuts": "Control+Z Meta+Z" },
  });
  const clearButton = el(doc, "button", {
    text: "Clear",
    attrs: { ...BUTTON, "data-action": "clear", "aria-keyshortcuts": "Shift+Delete" },
  });
  const areasButton = el(doc, "button", {
    text: "Hide areas",
    attrs: { ...BUTTON, "data-action": "areas", "aria-pressed": "false" },
  });
  const doneButton = el(doc, "button", {
    text: "Done",
    attrs: { ...BUTTON, "data-action": "done", "aria-keyshortcuts": "Enter" },
  });

  const promptText = el(doc, "span");
  const prompt = el(doc, "p", { className: TOOLBAR_PROMPT_CLASS }, [
    promptText,
    el(doc, "button", { text: "Discard", attrs: { ...BUTTON, "data-action": "discard-group" } }),
    el(doc, "button", { text: "Keep", attrs: { ...BUTTON, "data-action": "keep-group" } }),
  ]);
  prompt.hidden = true;
  const arrowList = el(doc, "ul", {
    className: ARROW_LIST_CLASS,
    attrs: { "aria-label": "Arrows" },
  });
  const groupSlot = el(doc, "div", { className: GROUP_SLOT_CLASS });
  const panel = el(doc, "div", { className: MARKUP_PANEL_CLASS }, [prompt, arrowList, groupSlot]);

  const row = el(doc, "div", { className: TOOLBAR_ROW_CLASS }, [
    ...toolButtons.values(),
    groupButton,
    brushGroup,
    undoButton,
    clearButton,
    areasButton,
    doneButton,
  ]);
  const element = el(
    doc,
    "div",
    {
      className: `${TOOLBAR_CLASS} ${INTERACTIVE_CLASS}`,
      attrs: { role: "group", "aria-label": "Annotation tools" },
    },
    [panel, row],
  );
  element.hidden = true;
  const liveRegion = el(doc, "div", {
    className: VISUALLY_HIDDEN_CLASS,
    attrs: { role: "status", "aria-live": "polite" },
  });
  ui.shadow.append(element, liveRegion);

  // Rendered arrow list state, so the list is rebuilt only when it changes.
  let listKey = "";

  element.addEventListener(
    "click",
    (event) => {
      const button = (event.target as Element | null)?.closest?.("button");
      if (button == null || !element.contains(button) || button.disabled) return;
      const tool = button.getAttribute("data-tool");
      if (tool !== null) {
        actions.setTool(tool as SelectionTool);
        return;
      }
      const index = Number(button.getAttribute("data-index"));
      switch (button.getAttribute("data-action")) {
        case "group":
          return actions.toggleGroup();
        case "undo":
          return actions.undo();
        case "clear":
          return actions.clear();
        case "areas":
          return actions.toggleAreas();
        case "done":
          return actions.done();
        case "select-arrow":
          return actions.selectArrow(index);
        case "delete-arrow":
          return actions.deleteArrow(index);
        case "discard-group":
          return actions.discardGroup();
        case "keep-group":
          return actions.keepGroup();
      }
    },
    { signal },
  );
  brushGroup.addEventListener(
    "change",
    (event) => {
      const input = event.target as HTMLInputElement;
      const size = Number(input.value);
      if (input.checked && (BRUSH_SIZES as readonly number[]).includes(size)) {
        actions.setBrush(size as BrushSize);
      }
    },
    { signal },
  );

  function renderArrows(count: number, selected: number | null): void {
    const key = `${count}:${selected ?? ""}`;
    if (key === listKey) return;
    listKey = key;
    // Keep keyboard focus in the list when the focused item is rebuilt.
    const active = ui.shadow.activeElement;
    const focusedIndex =
      active !== null && arrowList.contains(active)
        ? Number(active.getAttribute("data-index"))
        : null;
    const focusedAction = active?.getAttribute("data-action") ?? null;
    const items: HTMLElement[] = [];
    for (let i = 0; i < count; i++) {
      const n = String(i + 1);
      items.push(
        el(doc, "li", {}, [
          el(doc, "button", {
            text: `Arrow ${n}`,
            attrs: {
              ...BUTTON,
              "data-action": "select-arrow",
              "data-index": String(i),
              "aria-pressed": String(selected === i),
            },
          }),
          el(doc, "button", {
            text: "Delete",
            attrs: {
              ...BUTTON,
              "data-action": "delete-arrow",
              "data-index": String(i),
              "aria-label": `Delete arrow ${n}`,
            },
          }),
        ]),
      );
    }
    arrowList.replaceChildren(...items);
    arrowList.hidden = count === 0;
    if (focusedIndex !== null && Number.isInteger(focusedIndex)) {
      const index = Math.min(focusedIndex, count - 1);
      const target =
        index >= 0
          ? arrowList.querySelector<HTMLButtonElement>(
              `button[data-index="${index}"][data-action="${focusedAction}"]`,
            )
          : null;
      (target ?? doneButton).focus();
    }
  }

  const switcher: ToolSwitcher = {
    element,
    groupSlot,
    liveRegion,
    render(view) {
      element.hidden = !view.visible;
      for (const [tool, button] of toolButtons) {
        button.hidden = !view.tools.includes(tool);
        button.setAttribute("aria-pressed", String(view.tool === tool));
      }
      groupButton.hidden = !view.groupOffered;
      groupButton.setAttribute("aria-pressed", String(view.group));
      brushGroup.hidden = !view.brushOffered;
      for (const [size, input] of radios) input.checked = size === view.brush;
      undoButton.hidden = !view.markupOffered;
      undoButton.disabled = !view.canUndo;
      clearButton.hidden = !view.markupOffered;
      clearButton.disabled = !view.canClear;
      areasButton.hidden = !view.markupOffered;
      areasButton.setAttribute("aria-pressed", String(view.areasHidden));
      doneButton.hidden = !view.doneOffered;
      prompt.hidden = view.groupPrompt === null;
      promptText.textContent =
        view.groupPrompt === null ? "" : discardGroupQuestion(view.groupPrompt);
      renderArrows(view.arrowCount, view.selectedArrow);
      panel.hidden = prompt.hidden && arrowList.hidden && groupSlot.childElementCount === 0;
    },
    announce(text) {
      // Changing the text is what makes screen readers announce it again.
      liveRegion.textContent = liveRegion.textContent === text ? `${text}\u00a0` : text;
    },
    clearAnnouncement() {
      liveRegion.textContent = "";
    },
    destroy() {
      if (signal.aborted) return;
      ac.abort();
      element.remove();
      liveRegion.remove();
    },
  };
  return switcher;
}

/** The gap 9 question; Escape again also confirms it (see the ToolController Escape order). */
export function discardGroupQuestion(count: number): string {
  return `Discard ${count} grouped ${count === 1 ? "item" : "items"}?`;
}
