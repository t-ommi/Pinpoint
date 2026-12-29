// Shadow root stylesheet built from the shared design tokens (Req 30.7). The :host rule declares
// every token as a --pp-* custom property, and the rules below use only those variables for
// colors, border widths and font sizes. Everything lives inside the shadow root, so host page
// styles do not change the Pinpoint UI and these rules do not reach host page elements
// (Req 10.9, 16.8).
import {
  CATEGORIES,
  PRIORITIES,
  PRIORITY_TOKEN_KEYS,
  STATUSES,
  categoryColorVar,
  cssVariableDeclarations,
  statusColorVar,
} from "@pinpoint/shared";

/** Inline declarations on the host element, set with `!important` so host page CSS cannot hide or move it. */
export const HOST_DECLARATIONS: ReadonlyArray<readonly [string, string]> = [
  ["all", "initial"],
  ["display", "block"],
  ["position", "fixed"],
  ["inset", "0"],
  ["pointer-events", "none"],
  ["z-index", "2147483647"],
];

export const OVERLAY_CLASS = "pp-overlay";
export const INTERACTIVE_CLASS = "pp-interactive";
export const HIGHLIGHT_CLASS = "pp-highlight";
/** Outline around the element of the thread selected in the panel (Req 25.4). */
export const SELECTION_CLASS = "pp-selection";
/** Highlighter outline width in CSS pixels (Req 11.2); equals the focus ring token. */
export const HIGHLIGHT_OUTLINE_PX = 2;
export const PIN_LAYER_CLASS = "pp-pins";
export const PIN_CLASS = "pp-pin";
export const PIN_RESOLVED_CLASS = "pp-pin-resolved";
export const PIN_CHECK_CLASS = "pp-pin-check";
/** The "!" badge on the Pin of a Moved Area (annotation-tools Req 19.5). */
export const PIN_MOVED_CLASS = "pp-pin-moved";
/** Every Pin of the Feedback whose Pin is hovered or focused (annotation-tools Req 16.9). */
export const PIN_EMPHASIS_CLASS = "pp-pin-emphasis";
export const COMPOSER_CLASS = "pp-composer";
export const COMPOSER_FIELD_CLASS = "pp-composer-field";
export const COMPOSER_HINT_CLASS = "pp-composer-hint";
export const COMPOSER_ERROR_CLASS = "pp-composer-error";
export const COMPOSER_STATUS_CLASS = "pp-composer-status";
export const COMPOSER_ACTIONS_CLASS = "pp-composer-actions";
export const NOTICE_CLASS = "pp-notice";
/** Indicator shown while Review_Mode is in reattach mode (Req 28.3). */
export const REATTACH_INDICATOR_CLASS = "pp-reattach-indicator";
/** Pin of the thread selected in the panel (Req 25.4). */
export const PIN_ACTIVE_CLASS = "pp-pin-active";
/** Hidden from view, still read by assistive technology. */
export const VISUALLY_HIDDEN_CLASS = "pp-visually-hidden";
export const PANEL_CLASS = "pp-panel";
export const PANEL_TOGGLE_CLASS = "pp-panel-toggle";
export const PANEL_BODY_CLASS = "pp-panel-body";
export const PANEL_FILTERS_CLASS = "pp-panel-filters";
export const PANEL_LIST_CLASS = "pp-panel-list";
export const PANEL_ITEM_CLASS = "pp-panel-item";
export const PANEL_PIN_NUMBER_CLASS = "pp-panel-pin-number";
export const PANEL_BADGES_CLASS = "pp-panel-badges";
export const PANEL_BADGE_CLASS = "pp-badge";
export const PANEL_UNLOCATED_CLASS = "pp-badge-unlocated";
export const PANEL_STATE_CLASS = "pp-panel-state";
export const PANEL_ERROR_CLASS = "pp-panel-error";
export const PANEL_THREAD_CLASS = "pp-panel-thread";
export const PANEL_META_CLASS = "pp-panel-meta";
export const PANEL_TEXT_CLASS = "pp-panel-text";
export const PANEL_REPLIES_CLASS = "pp-panel-replies";
export const PANEL_FIELD_CLASS = "pp-panel-field";
export const PANEL_BUTTON_CLASS = "pp-panel-button";
export const PANEL_PRIMARY_CLASS = "pp-panel-primary";
/** Edit_Confirmation and Delete_Confirmation dialogs (Req 13.12, 13.13, 16.6). */
export const CONFIRM_BACKDROP_CLASS = "pp-confirm-backdrop";
export const CONFIRM_CLASS = "pp-confirm";
export const CONFIRM_ACTIONS_CLASS = "pp-confirm-actions";
export const CONFIRM_DESTRUCTIVE_CLASS = "pp-confirm-destructive";
/** ToolSwitcher and MarkupPanel (annotation-tools Req 1.1, 1.5). */
export const TOOLBAR_CLASS = "pp-toolbar";
export const TOOLBAR_ROW_CLASS = "pp-toolbar-row";
export const TOOLBAR_PROMPT_CLASS = "pp-toolbar-prompt";
export const MARKUP_PANEL_CLASS = "pp-markup-panel";
export const ARROW_LIST_CLASS = "pp-arrow-list";
export const GROUP_SLOT_CLASS = "pp-group-slot";
/** PaintSurface: the viewport hit target of the Area_Tool and Arrow_Tool (annotation-tools Req 2.1, 15.1). */
export const PAINT_SURFACE_CLASS = "pp-paint-surface";
/** PaintLayer: Stroke and Arrow canvases, Group_Item outlines (Req 2.2, 2.3, 15.6, 16.3). */
export const PAINT_LAYER_CLASS = "pp-paint-layer";
export const PAINT_CANVAS_CLASS = "pp-paint-canvas";
export const STROKE_CANVAS_CLASS = "pp-stroke-canvas";
export const ARROW_CANVAS_CLASS = "pp-arrow-canvas";
export const GROUP_OUTLINE_CLASS = "pp-group-outline";
export const GROUP_OUTLINE_BADGE_CLASS = "pp-group-outline-badge";
/** Keyboard Markup: the focus target, the keyboard rectangle and the Arrow points (Req 13.1, 13.2). */
export const KEYBOARD_MARKUP_CLASS = "pp-keyboard-markup";
export const KEYBOARD_RECT_CLASS = "pp-keyboard-rect";
export const KEYBOARD_POINT_CLASS = "pp-keyboard-point";
/** AreaHighlightRenderer: the SVG layer and one group per stored Area (annotation-tools Req 7.1, 7.4, 7.6, 7.7). */
export const AREA_LAYER_CLASS = "pp-area-layer";
export const AREA_HIGHLIGHT_CLASS = "pp-area";
/** Full emphasis: the Feedback's Pin is hovered or focused, or its thread is open (Req 7.4, 16.9). */
export const AREA_EMPHASIS_CLASS = "pp-area-emphasis";
export const AREA_HALO_CLASS = "pp-area-halo";
export const AREA_SHAPE_CLASS = "pp-area-shape";
export const AREA_ARROWS_CLASS = "pp-area-arrows";
/** ConflictDialog (annotation-tools Req 20.9 to 20.12). */
export const CONFLICT_CLASS = "pp-conflict";
export const CONFLICT_TEXT_CLASS = "pp-conflict-text";
export const CONFLICT_ACTIONS_CLASS = "pp-conflict-actions";
/** The ghost drawing of the stored Markup from the 409 response, beside the draft. */
export const CONFLICT_GHOST_LAYER_CLASS = "pp-conflict-ghost-layer";
export const CONFLICT_GHOST_CLASS = "pp-conflict-ghost";
export const CONFLICT_GHOST_HALO_CLASS = "pp-conflict-ghost-halo";
export const CONFLICT_GHOST_SHAPE_CLASS = "pp-conflict-ghost-shape";
export const CONFLICT_GHOST_ARROWS_CLASS = "pp-conflict-ghost-arrows";

/** Priority badge, Edited_Marker and history dialog classes (Req 6.7, 11.1, 12.9). */
export const PANEL_EDITED_CLASS = "pp-edited";
export const PANEL_TOOLTIP_CLASS = "pp-edited-tip";
export const PANEL_ACTIONS_CLASS = "pp-panel-actions";
export const PANEL_HISTORY_CLASS = "pp-history";
const BORDER = "var(--pp-border-width) solid";
const FOCUS_RING = "var(--pp-focus-ring-width) solid var(--pp-color-focus)";

/** One fill rule per Status, keyed by the `data-status` attribute (Req 18.7). */
const PIN_STATUS_RULES = STATUSES.map(
  (status) => `.${PIN_CLASS}[data-status="${status}"] { background: ${statusColorVar(status)}; }`,
).join("\n");

/** One badge color per Status and per Category (Req 30.6, 30.7). */
const BADGE_RULES = [
  ...STATUSES.map(
    (status) =>
      `.${PANEL_BADGE_CLASS}[data-status="${status}"] { background: ${statusColorVar(status)}; }`,
  ),
  ...CATEGORIES.map(
    (category) =>
      `.${PANEL_BADGE_CLASS}[data-category="${category}"] { background: ${categoryColorVar(category)}; }`,
  ),
  ...PRIORITIES.map(
    (priority) =>
      `.${PANEL_BADGE_CLASS}[data-priority="${priority}"] { background: var(--pp-color-priority-${PRIORITY_TOKEN_KEYS[priority]}); }`,
  ),
].join("\n");

export const BASE_STYLES = `
:host {
${cssVariableDeclarations()}
  all: initial;
  display: block;
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 2147483647;
  font-family: var(--pp-font-family-sans);
  font-size: var(--pp-font-size-sm);
  line-height: 1.4;
  color: var(--pp-color-text);
}
*, *::before, *::after { box-sizing: border-box; }
.${OVERLAY_CLASS} {
  position: fixed;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
}
.${INTERACTIVE_CLASS} { pointer-events: auto; }
.${HIGHLIGHT_CLASS}, .${SELECTION_CLASS} {
  position: absolute;
  top: 0;
  left: 0;
  width: 0;
  height: 0;
  pointer-events: none;
  outline: var(--pp-focus-ring-width) solid var(--pp-color-accent);
  outline-offset: 0;
  background: var(--pp-color-highlight-fill);
  will-change: transform;
}
.${HIGHLIGHT_CLASS}[hidden], .${SELECTION_CLASS}[hidden] { display: none; }
.${PIN_CLASS} {
  position: absolute;
  top: 0;
  left: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
  min-width: 24px;
  height: 24px;
  padding: 0 6px;
  border: ${BORDER} var(--pp-color-surface);
  border-radius: var(--pp-radius-full);
  background: var(--pp-color-status-open);
  color: var(--pp-color-badge-fg);
  font-family: var(--pp-font-family-sans);
  font-size: var(--pp-font-size-xs);
  font-weight: 600;
  line-height: 1;
  box-shadow: 0 1px 3px var(--pp-color-shadow);
  cursor: pointer;
  will-change: transform;
}
${PIN_STATUS_RULES}
.${PIN_CLASS}.${PIN_RESOLVED_CLASS} { background: ${statusColorVar("Resolved")}; }
.${PIN_CLASS}:focus-visible { outline: ${FOCUS_RING}; outline-offset: var(--pp-focus-ring-offset); }
.${PIN_CLASS}[hidden] { display: none; }
.${PIN_MOVED_CLASS} {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 14px;
  height: 14px;
  border-radius: var(--pp-radius-full);
  background: var(--pp-color-danger);
  color: var(--pp-color-danger-fg);
  font-size: var(--pp-font-size-xs);
  font-weight: 700;
}
.${PIN_CLASS}.${PIN_EMPHASIS_CLASS} {
  outline: ${FOCUS_RING};
  outline-offset: var(--pp-focus-ring-offset);
}
.${COMPOSER_CLASS} {
  position: fixed;
  /* Above the ToolSwitcher, which is later in the shadow root: the Composer can be placed over the
     bottom tool bar, and its Priority field and Add feedback button must stay clickable. */
  z-index: 1;
  top: 0;
  left: 0;
  width: 320px;
  max-width: calc(100vw - 16px);
  max-height: calc(100vh - 16px);
  overflow: auto;
  margin: 0;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-family: var(--pp-font-family-sans);
  font-size: var(--pp-font-size-sm);
  line-height: 1.4;
  background: var(--pp-color-surface);
  color: var(--pp-color-text);
  border: ${BORDER} var(--pp-color-border);
  border-radius: var(--pp-radius-md);
  box-shadow: 0 8px 24px var(--pp-color-shadow);
}
.${COMPOSER_CLASS}[hidden] { display: none; }
.${COMPOSER_CLASS} h2 { margin: 0; font-size: var(--pp-font-size-base); font-weight: 600; }
.${COMPOSER_FIELD_CLASS} { display: flex; flex-direction: column; gap: 4px; }
.${COMPOSER_FIELD_CLASS} label { font-weight: 500; }
.${COMPOSER_CLASS} input, .${COMPOSER_CLASS} textarea, .${COMPOSER_CLASS} select {
  font-family: inherit;
  font-size: var(--pp-font-size-sm);
  color: inherit;
  padding: 6px 8px;
  border: ${BORDER} var(--pp-color-control-border);
  border-radius: var(--pp-radius-sm);
  background: var(--pp-color-surface);
}
.${COMPOSER_CLASS} textarea { resize: vertical; }
.${COMPOSER_HINT_CLASS} { margin: 0; color: var(--pp-color-text-muted); font-size: var(--pp-font-size-xs); }
.${COMPOSER_CLASS} [aria-invalid="true"] { border-color: var(--pp-color-danger); }
.${COMPOSER_ERROR_CLASS}, .${COMPOSER_STATUS_CLASS} {
  margin: 0;
  color: var(--pp-color-danger);
  font-size: var(--pp-font-size-xs);
}
.${COMPOSER_ERROR_CLASS}:empty, .${COMPOSER_STATUS_CLASS}:empty { display: none; }
.${COMPOSER_ACTIONS_CLASS} { display: flex; justify-content: flex-end; gap: 8px; }
.${COMPOSER_ACTIONS_CLASS} button {
  font-family: inherit;
  font-size: var(--pp-font-size-sm);
  font-weight: 500;
  padding: 6px 12px;
  border-radius: var(--pp-radius-sm);
  border: ${BORDER} var(--pp-color-control-border);
  background: var(--pp-color-surface);
  color: var(--pp-color-text);
  cursor: pointer;
}
.${COMPOSER_ACTIONS_CLASS} button[type="submit"] {
  background: var(--pp-color-accent);
  border-color: var(--pp-color-accent);
  color: var(--pp-color-accent-fg);
}
.${COMPOSER_ACTIONS_CLASS} button:disabled { opacity: 0.6; cursor: default; }
.${COMPOSER_CLASS} :focus-visible { outline: ${FOCUS_RING}; outline-offset: var(--pp-focus-ring-offset); }
.${NOTICE_CLASS} {
  position: fixed;
  left: 50%;
  bottom: 16px;
  transform: translateX(-50%);
  max-width: calc(100vw - 32px);
  padding: 8px 12px;
  border-radius: var(--pp-radius-sm);
  background: var(--pp-color-inverse);
  color: var(--pp-color-inverse-fg);
  font-family: var(--pp-font-family-sans);
  font-size: var(--pp-font-size-sm);
}
.${NOTICE_CLASS}[data-tone="error"] { background: var(--pp-color-danger); color: var(--pp-color-danger-fg); }
.${NOTICE_CLASS}[hidden] { display: none; }
.${REATTACH_INDICATOR_CLASS} {
  position: fixed;
  left: 50%;
  top: 16px;
  transform: translateX(-50%);
  max-width: calc(100vw - 32px);
  padding: 8px 12px;
  border-radius: var(--pp-radius-sm);
  background: var(--pp-color-surface);
  color: var(--pp-color-text);
  border: ${BORDER} var(--pp-color-border);
  font-family: var(--pp-font-family-sans);
  font-size: var(--pp-font-size-sm);
  overflow-wrap: anywhere;
}
.${REATTACH_INDICATOR_CLASS}[hidden] { display: none; }
.${PIN_CLASS}.${PIN_ACTIVE_CLASS} {
  outline: ${FOCUS_RING};
  outline-offset: var(--pp-focus-ring-offset);
}
.${VISUALLY_HIDDEN_CLASS} {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
/* Bottom-left, opening upward: clear of site headers and of the launcher at bottom-right. */
.${PANEL_CLASS} {
  position: fixed;
  left: 16px;
  bottom: 16px;
  width: 360px;
  max-width: calc(100vw - 32px);
  display: flex;
  flex-direction: column-reverse;
  align-items: flex-start;
  gap: 8px;
  font-family: var(--pp-font-family-sans);
  font-size: var(--pp-font-size-sm);
  color: var(--pp-color-text);
}
.${PANEL_CLASS}[hidden], .${PANEL_CLASS} [hidden] { display: none; }
.${PANEL_CLASS} button, .${PANEL_CLASS} select, .${PANEL_CLASS} textarea {
  font-family: inherit;
  font-size: var(--pp-font-size-sm);
  color: inherit;
}
.${PANEL_CLASS} :focus-visible { outline: ${FOCUS_RING}; outline-offset: var(--pp-focus-ring-offset); }
.${PANEL_TOGGLE_CLASS}, .${PANEL_BUTTON_CLASS} {
  margin: 0;
  padding: 6px 12px;
  border: ${BORDER} var(--pp-color-control-border);
  border-radius: var(--pp-radius-sm);
  background: var(--pp-color-surface);
  font-weight: 500;
  cursor: pointer;
}
.${PANEL_TOGGLE_CLASS} {
  border-color: var(--pp-color-accent);
  border-radius: var(--pp-radius-full);
  box-shadow: 0 2px 8px var(--pp-color-shadow);
  font-weight: 600;
}
.${PANEL_TOGGLE_CLASS}[aria-expanded="true"], .${PANEL_PRIMARY_CLASS} {
  background: var(--pp-color-accent);
  border-color: var(--pp-color-accent);
  color: var(--pp-color-accent-fg);
}
.${PANEL_BUTTON_CLASS}:disabled { opacity: 0.6; cursor: default; }
.${PANEL_BODY_CLASS} {
  align-self: stretch;
  max-height: calc(100vh - 140px);
  overflow: auto;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  background: var(--pp-color-surface);
  border: ${BORDER} var(--pp-color-border);
  border-radius: var(--pp-radius-md);
  box-shadow: 0 8px 24px var(--pp-color-shadow);
}
.${PANEL_BODY_CLASS} h2, .${PANEL_BODY_CLASS} h3 {
  margin: 0;
  font-size: var(--pp-font-size-base);
  font-weight: 600;
}
.${PANEL_FILTERS_CLASS} { display: flex; gap: 8px; }
.${PANEL_FIELD_CLASS} { display: flex; flex: 1; flex-direction: column; gap: 4px; }
.${PANEL_FIELD_CLASS} label { font-weight: 500; }
.${PANEL_FIELD_CLASS} select, .${PANEL_FIELD_CLASS} textarea {
  padding: 6px 8px;
  border: ${BORDER} var(--pp-color-control-border);
  border-radius: var(--pp-radius-sm);
  background: var(--pp-color-surface);
}
.${PANEL_FIELD_CLASS} textarea { resize: vertical; }
.${PANEL_FIELD_CLASS} [aria-invalid="true"] { border-color: var(--pp-color-danger); }
.${PANEL_LIST_CLASS}, .${PANEL_REPLIES_CLASS} {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.${PANEL_ITEM_CLASS} {
  width: 100%;
  margin: 0;
  padding: 8px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  text-align: left;
  border: ${BORDER} var(--pp-color-border);
  border-radius: var(--pp-radius-sm);
  background: var(--pp-color-surface);
  cursor: pointer;
}
.${PANEL_ITEM_CLASS}:hover { background: var(--pp-color-surface-muted); }
.${PANEL_ITEM_CLASS} strong { font-weight: 600; }
.${PANEL_PIN_NUMBER_CLASS} { color: var(--pp-color-text-muted); font-size: var(--pp-font-size-xs); }
.${PANEL_BADGES_CLASS} { display: flex; flex-wrap: wrap; gap: 4px; }
.${PANEL_BADGE_CLASS} {
  display: inline-block;
  padding: 2px 8px;
  border-radius: var(--pp-radius-full);
  background: var(--pp-color-text-muted);
  color: var(--pp-color-badge-fg);
  font-size: var(--pp-font-size-xs);
  font-weight: 600;
}
${BADGE_RULES}
.${PANEL_BADGE_CLASS}.${PANEL_UNLOCATED_CLASS} {
  background: var(--pp-color-surface-muted);
  color: var(--pp-color-text);
  border: ${BORDER} var(--pp-color-control-border);
}
.${PANEL_STATE_CLASS} {
  margin: 0;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  color: var(--pp-color-text-muted);
}
.${PANEL_STATE_CLASS} p { margin: 0; }
.${PANEL_ERROR_CLASS} { margin: 0; color: var(--pp-color-danger); font-size: var(--pp-font-size-xs); }
.${PANEL_ERROR_CLASS}:empty { display: none; }
.${PANEL_THREAD_CLASS} { display: flex; flex-direction: column; gap: 8px; }
.${PANEL_META_CLASS} { margin: 0; color: var(--pp-color-text-muted); font-size: var(--pp-font-size-xs); }
.${PANEL_TEXT_CLASS} { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.${PANEL_REPLIES_CLASS} li {
  padding: 8px;
  border-radius: var(--pp-radius-sm);
  background: var(--pp-color-surface-muted);
}
.${PANEL_EDITED_CLASS} {
  position: relative;
  display: inline-block;
  text-decoration: underline dotted;
  cursor: help;
}
.${PANEL_TOOLTIP_CLASS} {
  display: none;
  position: absolute;
  left: 0;
  top: 100%;
  z-index: 1;
  white-space: nowrap;
  padding: 2px 6px;
  border-radius: var(--pp-radius-sm);
  background: var(--pp-color-text);
  color: var(--pp-color-surface);
  font-size: var(--pp-font-size-xs);
}
.${PANEL_EDITED_CLASS}:hover .${PANEL_TOOLTIP_CLASS},
.${PANEL_EDITED_CLASS}:focus .${PANEL_TOOLTIP_CLASS} { display: block; }
.${PANEL_EDITED_CLASS}:focus-visible { outline: ${FOCUS_RING}; outline-offset: var(--pp-focus-ring-offset); }
.${PANEL_ACTIONS_CLASS} { display: flex; flex-wrap: wrap; gap: 8px; }
.${PANEL_HISTORY_CLASS} { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.${PANEL_HISTORY_CLASS} li { padding: 8px; border-radius: var(--pp-radius-sm); background: var(--pp-color-surface-muted); }
.${CONFIRM_BACKDROP_CLASS} {
  position: fixed;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: var(--pp-color-shadow);
}
.${CONFIRM_BACKDROP_CLASS}[hidden] { display: none; }
.${CONFIRM_CLASS} {
  width: 360px;
  max-width: 100%;
  max-height: calc(100vh - 32px);
  overflow: auto;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  font-family: var(--pp-font-family-sans);
  font-size: var(--pp-font-size-sm);
  line-height: 1.4;
  background: var(--pp-color-surface);
  color: var(--pp-color-text);
  border: ${BORDER} var(--pp-color-border);
  border-radius: var(--pp-radius-md);
  box-shadow: 0 8px 24px var(--pp-color-shadow);
}
.${CONFIRM_CLASS} h2 { margin: 0; font-size: var(--pp-font-size-base); font-weight: 600; }
.${CONFIRM_CLASS} p { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.${CONFIRM_CLASS}:focus-visible, .${CONFIRM_CLASS} :focus-visible {
  outline: ${FOCUS_RING};
  outline-offset: var(--pp-focus-ring-offset);
}
.${CONFIRM_ACTIONS_CLASS} { display: flex; justify-content: flex-end; gap: 8px; }
.${CONFIRM_ACTIONS_CLASS} button {
  font-family: inherit;
  font-size: var(--pp-font-size-sm);
  font-weight: 500;
  padding: 6px 12px;
  border-radius: var(--pp-radius-sm);
  border: ${BORDER} var(--pp-color-control-border);
  background: var(--pp-color-surface);
  color: var(--pp-color-text);
  cursor: pointer;
}
.${CONFIRM_ACTIONS_CLASS} button[data-role="confirm"] {
  background: var(--pp-color-accent);
  border-color: var(--pp-color-accent);
  color: var(--pp-color-accent-fg);
}
.${CONFIRM_ACTIONS_CLASS} button.${CONFIRM_DESTRUCTIVE_CLASS} {
  background: var(--pp-color-danger);
  border-color: var(--pp-color-danger);
  color: var(--pp-color-danger-fg);
}
.${CONFIRM_ACTIONS_CLASS} button:disabled { opacity: 0.6; cursor: default; }
/* Bottom center, above the notice line (assumed). */
.${TOOLBAR_CLASS} {
  position: fixed;
  left: 50%;
  bottom: 64px;
  transform: translateX(-50%);
  max-width: calc(100vw - 32px);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  font-family: var(--pp-font-family-sans);
  font-size: var(--pp-font-size-sm);
  color: var(--pp-color-text);
}
.${TOOLBAR_CLASS}[hidden], .${TOOLBAR_CLASS} [hidden] { display: none; }
.${TOOLBAR_ROW_CLASS}, .${MARKUP_PANEL_CLASS} {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  padding: 6px;
  background: var(--pp-color-surface);
  border: ${BORDER} var(--pp-color-border);
  border-radius: var(--pp-radius-md);
  box-shadow: 0 4px 12px var(--pp-color-shadow);
}
.${MARKUP_PANEL_CLASS} { flex-direction: column; align-items: stretch; }
.${TOOLBAR_CLASS} button {
  margin: 0;
  padding: 6px 10px;
  font-family: inherit;
  font-size: var(--pp-font-size-sm);
  font-weight: 500;
  border: ${BORDER} var(--pp-color-control-border);
  border-radius: var(--pp-radius-sm);
  background: var(--pp-color-surface);
  color: var(--pp-color-text);
  cursor: pointer;
}
/* Pressed: accent fill plus bold text and an inner ring, so the state is not color alone. */
.${TOOLBAR_CLASS} button[aria-pressed="true"] {
  background: var(--pp-color-accent);
  border-color: var(--pp-color-accent);
  color: var(--pp-color-accent-fg);
  font-weight: 700;
  box-shadow: inset 0 0 0 1px var(--pp-color-accent-fg);
}
.${TOOLBAR_CLASS} button:disabled { opacity: 0.6; cursor: default; }
.${TOOLBAR_CLASS} :focus-visible { outline: ${FOCUS_RING}; outline-offset: var(--pp-focus-ring-offset); }
.${ARROW_LIST_CLASS} {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.${ARROW_LIST_CLASS} li { display: flex; align-items: center; gap: 4px; }
.${TOOLBAR_PROMPT_CLASS} { margin: 0; display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
/* touch-action: none keeps pen input from panning the page (Req 2.9). The Area_Tool (Lasso) uses the
   crosshair cursor (lasso-area-tool Req 1.6). */
.${PAINT_SURFACE_CLASS} {
  position: fixed;
  inset: 0;
  pointer-events: auto;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
  cursor: crosshair;
}
/* A Composer is open for the Markup: the region stays fixed until it is cancelled (Req 3.3). */
.${PAINT_SURFACE_CLASS}[data-suspended] { pointer-events: none; }
/* PaintLayer: canvases, Group_Item outlines, never a pointer target.
   Lasso fills are drawn opaque on a 40% canvas, so overlaps do not darken (Req 2.3); the Arrow
   canvas stays opaque so Arrows stay legible (Req 15.6). */
.${PAINT_LAYER_CLASS} { position: fixed; inset: 0; overflow: hidden; pointer-events: none; }
.${PAINT_CANVAS_CLASS} { position: fixed; top: 0; left: 0; pointer-events: none; }
.${STROKE_CANVAS_CLASS} { opacity: 0.4; }
.${ARROW_CANVAS_CLASS} { opacity: 1; }
.${GROUP_OUTLINE_CLASS} {
  position: absolute;
  top: 0;
  left: 0;
  pointer-events: none;
  will-change: transform;
}
.${GROUP_OUTLINE_CLASS} {
  outline: var(--pp-focus-ring-width) dashed var(--pp-color-accent);
  box-shadow: inset 0 0 0 var(--pp-focus-ring-width) var(--pp-color-surface);
}
.${GROUP_OUTLINE_BADGE_CLASS} {
  position: absolute;
  top: -12px;
  left: -12px;
  min-width: 24px;
  height: 24px;
  padding: 0 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: ${BORDER} var(--pp-color-surface);
  border-radius: var(--pp-radius-full);
  background: var(--pp-color-accent);
  color: var(--pp-color-accent-fg);
  font-family: var(--pp-font-family-sans);
  font-size: var(--pp-font-size-xs);
  font-weight: 600;
  line-height: 1;
}
.${GROUP_OUTLINE_CLASS}[hidden] { display: none; }
/* Keyboard Markup: a focusable full-viewport target that never takes pointer input. The
   rectangle and points carry the focus ring, because they are what the keys move. */
.${KEYBOARD_MARKUP_CLASS} { position: fixed; inset: 0; pointer-events: none; outline: none; }
.${KEYBOARD_RECT_CLASS}, .${KEYBOARD_POINT_CLASS} {
  position: absolute;
  top: 0;
  left: 0;
  pointer-events: none;
  will-change: transform;
}
.${KEYBOARD_RECT_CLASS} {
  outline: ${FOCUS_RING};
  outline-offset: 0;
  background: var(--pp-color-highlight-fill);
}
.${KEYBOARD_POINT_CLASS} {
  width: 12px;
  height: 12px;
  margin: -6px 0 0 -6px;
  border-radius: var(--pp-radius-full);
  background: var(--pp-color-surface);
  border: ${BORDER} var(--pp-color-accent);
  outline: ${FOCUS_RING};
  outline-offset: 1px;
}
.${KEYBOARD_RECT_CLASS}[hidden], .${KEYBOARD_POINT_CLASS}[hidden] { display: none; }
/* Stored Area_Highlights: one viewport SVG that is never a pointer target (Req 7.6). Low
   emphasis is the default: 8% fill and a dashed outline. Full emphasis has an 18% fill and a
   solid outline, so the state does not rely on color (Req 7.4, 7.7). The light halo under the
   2 px accent outline, and around the Arrows, keeps 3:1 contrast on dark pages (Req 7.7, 15.6). */
.${AREA_LAYER_CLASS} {
  position: fixed;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
  pointer-events: none;
}
.${AREA_LAYER_CLASS} * { pointer-events: none; }
.${AREA_LAYER_CLASS}[hidden], .${AREA_HIGHLIGHT_CLASS}[hidden] { display: none; }
.${AREA_HALO_CLASS} {
  fill: none;
  stroke: var(--pp-color-surface);
  stroke-width: 4px;
  stroke-linejoin: round;
}
.${AREA_SHAPE_CLASS} {
  fill: var(--pp-color-accent);
  fill-opacity: 0.08;
  stroke: var(--pp-color-accent);
  stroke-width: 2px;
  stroke-linejoin: round;
  stroke-dasharray: 6 4;
  transition: fill-opacity 120ms ease-out;
}
.${AREA_HIGHLIGHT_CLASS}.${AREA_EMPHASIS_CLASS} .${AREA_SHAPE_CLASS} {
  fill-opacity: 0.18;
  stroke-dasharray: none;
}
.${AREA_ARROWS_CLASS} {
  fill: var(--pp-color-accent);
  stroke: var(--pp-color-surface);
  stroke-width: 2px;
  stroke-linejoin: round;
  paint-order: stroke;
  transition: stroke-width 120ms ease-out;
}
.${AREA_HIGHLIGHT_CLASS}.${AREA_EMPHASIS_CLASS} .${AREA_ARROWS_CLASS} { stroke-width: 4px; }
@media (prefers-reduced-motion: reduce) {
  .${AREA_SHAPE_CLASS}, .${AREA_ARROWS_CLASS} { transition: none; }
}
/* ConflictDialog: a modal alertdialog at the top center of the viewport (Req 20.9, 20.12). */
.${CONFLICT_CLASS} {
  position: fixed;
  left: 50%;
  top: 64px;
  transform: translateX(-50%);
  box-sizing: border-box;
  width: 360px;
  max-width: calc(100vw - 32px);
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  font-family: var(--pp-font-family-sans);
  font-size: var(--pp-font-size-sm);
  line-height: 1.4;
  background: var(--pp-color-surface);
  color: var(--pp-color-text);
  border: ${BORDER} var(--pp-color-border);
  border-radius: var(--pp-radius-md);
  box-shadow: 0 8px 24px var(--pp-color-shadow);
  overflow-wrap: anywhere;
}
.${CONFLICT_CLASS}[hidden] { display: none; }
.${CONFLICT_CLASS} h2 { margin: 0; font-size: var(--pp-font-size-base); font-weight: 600; }
.${CONFLICT_TEXT_CLASS} { margin: 0; color: var(--pp-color-text-muted); }
.${CONFLICT_ACTIONS_CLASS} { display: flex; justify-content: flex-end; gap: 8px; }
.${CONFLICT_ACTIONS_CLASS} button {
  font-family: inherit;
  font-size: var(--pp-font-size-sm);
  padding: 6px 12px;
  border-radius: var(--pp-radius-sm);
  border: ${BORDER} var(--pp-color-control-border);
  background: var(--pp-color-surface);
  color: var(--pp-color-text);
  cursor: pointer;
}
.${CONFLICT_CLASS}:focus-visible, .${CONFLICT_CLASS} :focus-visible {
  outline: ${FOCUS_RING};
  outline-offset: var(--pp-focus-ring-offset);
}
/* The ghost: the other person's stored Markup, never a pointer target, drawn with a neutral
   dashed outline and no fill so it reads as distinct from the accent draft and Area_Highlights. */
.${CONFLICT_GHOST_LAYER_CLASS} {
  position: fixed;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
  pointer-events: none;
}
.${CONFLICT_GHOST_LAYER_CLASS} * { pointer-events: none; }
.${CONFLICT_GHOST_LAYER_CLASS}[hidden], .${CONFLICT_GHOST_CLASS}[hidden] { display: none; }
.${CONFLICT_GHOST_HALO_CLASS} {
  fill: none;
  stroke: var(--pp-color-surface);
  stroke-width: 4px;
  stroke-linejoin: round;
}
.${CONFLICT_GHOST_SHAPE_CLASS} {
  fill: none;
  stroke: var(--pp-color-text-muted);
  stroke-width: 2px;
  stroke-linejoin: round;
  stroke-dasharray: 4 3;
}
.${CONFLICT_GHOST_ARROWS_CLASS} {
  fill: none;
  stroke: var(--pp-color-text-muted);
  stroke-width: 2px;
  stroke-linejoin: round;
  stroke-dasharray: 4 3;
}
`;
