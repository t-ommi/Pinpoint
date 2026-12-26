// Shadow root stylesheet built from the shared design tokens (Req 30.7). The :host rule declares
// every token as a --pp-* custom property, and the rules below use only those variables for
// colors, border widths and font sizes. Everything lives inside the shadow root, so host page
// styles do not change the Pinpoint UI and these rules do not reach host page elements
// (Req 10.9, 16.8).
import { STATUSES, cssVariableDeclarations, statusColorVar } from "@pinpoint/shared";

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
/** Highlighter outline width in CSS pixels (Req 11.2); equals the focus ring token. */
export const HIGHLIGHT_OUTLINE_PX = 2;
export const PIN_LAYER_CLASS = "pp-pins";
export const PIN_CLASS = "pp-pin";
export const PIN_RESOLVED_CLASS = "pp-pin-resolved";
export const PIN_CHECK_CLASS = "pp-pin-check";
export const COMPOSER_CLASS = "pp-composer";
export const COMPOSER_FIELD_CLASS = "pp-composer-field";
export const COMPOSER_ERROR_CLASS = "pp-composer-error";
export const COMPOSER_STATUS_CLASS = "pp-composer-status";
export const COMPOSER_ACTIONS_CLASS = "pp-composer-actions";
export const NOTICE_CLASS = "pp-notice";

const BORDER = "var(--pp-border-width) solid";
const FOCUS_RING = "var(--pp-focus-ring-width) solid var(--pp-color-focus)";

/** One fill rule per Status, keyed by the `data-status` attribute (Req 18.7). */
const PIN_STATUS_RULES = STATUSES.map(
  (status) => `.${PIN_CLASS}[data-status="${status}"] { background: ${statusColorVar(status)}; }`,
).join("\n");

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
.${HIGHLIGHT_CLASS} {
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
.${HIGHLIGHT_CLASS}[hidden] { display: none; }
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
.${COMPOSER_CLASS} {
  position: fixed;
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
  font-size: var(--pp-font-size-sm);
}
.${NOTICE_CLASS}[data-tone="error"] { background: var(--pp-color-danger); color: var(--pp-color-danger-fg); }
.${NOTICE_CLASS}[hidden] { display: none; }
`;
