// Provisional shadow root stylesheet. Task 14.1 replaces these literal values with the shared
// design tokens. Everything lives inside the shadow root, so host page styles do not change the
// Pinpoint UI and these rules do not reach host page elements (Req 10.9, 16.8).
import { STATUSES } from "@pinpoint/shared";

/** The "in progress" Status label, taken from the shared list so it is not duplicated (Req 32.4). */
const IN_PROGRESS_STATUS = STATUSES[1];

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
/** Highlighter outline width in CSS pixels (Req 11.2). */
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

export const BASE_STYLES = `
:host {
  all: initial;
  display: block;
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 2147483647;
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  font-size: 14px;
  line-height: 1.4;
  color: #111827;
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
  outline: ${HIGHLIGHT_OUTLINE_PX}px solid #2563eb;
  outline-offset: 0;
  background: rgba(37, 99, 235, 0.08);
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
  border: 2px solid #ffffff;
  border-radius: 12px;
  background: #2563eb;
  color: #ffffff;
  font: 600 12px/1 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.3);
  cursor: pointer;
  will-change: transform;
}
.${PIN_CLASS}[data-status="${IN_PROGRESS_STATUS}"] { background: #d97706; }
.${PIN_CLASS}.${PIN_RESOLVED_CLASS} { background: #16a34a; }
.${PIN_CLASS}:focus-visible { outline: 2px solid #111827; outline-offset: 2px; }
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
  background: #ffffff;
  border: 1px solid #d1d5db;
  border-radius: 8px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.18);
}
.${COMPOSER_CLASS}[hidden] { display: none; }
.${COMPOSER_CLASS} h2 { margin: 0; font-size: 15px; font-weight: 600; }
.${COMPOSER_FIELD_CLASS} { display: flex; flex-direction: column; gap: 4px; }
.${COMPOSER_FIELD_CLASS} label { font-weight: 500; }
.${COMPOSER_CLASS} input, .${COMPOSER_CLASS} textarea, .${COMPOSER_CLASS} select {
  font: inherit;
  color: inherit;
  padding: 6px 8px;
  border: 1px solid #6b7280;
  border-radius: 6px;
  background: #ffffff;
}
.${COMPOSER_CLASS} textarea { resize: vertical; }
.${COMPOSER_CLASS} [aria-invalid="true"] { border-color: #b91c1c; }
.${COMPOSER_ERROR_CLASS}, .${COMPOSER_STATUS_CLASS} { margin: 0; color: #b91c1c; font-size: 13px; }
.${COMPOSER_ERROR_CLASS}:empty, .${COMPOSER_STATUS_CLASS}:empty { display: none; }
.${COMPOSER_ACTIONS_CLASS} { display: flex; justify-content: flex-end; gap: 8px; }
.${COMPOSER_ACTIONS_CLASS} button {
  font: inherit;
  padding: 6px 12px;
  border-radius: 6px;
  border: 1px solid #6b7280;
  background: #ffffff;
  color: #111827;
  cursor: pointer;
}
.${COMPOSER_ACTIONS_CLASS} button[type="submit"] { background: #2563eb; border-color: #2563eb; color: #ffffff; }
.${COMPOSER_ACTIONS_CLASS} button:disabled { opacity: 0.6; cursor: default; }
.${COMPOSER_CLASS} :focus-visible { outline: 2px solid #2563eb; outline-offset: 2px; }
.${NOTICE_CLASS} {
  position: fixed;
  left: 50%;
  bottom: 16px;
  transform: translateX(-50%);
  max-width: calc(100vw - 32px);
  padding: 8px 12px;
  border-radius: 6px;
  background: #111827;
  color: #ffffff;
}
.${NOTICE_CLASS}[data-tone="error"] { background: #b91c1c; }
.${NOTICE_CLASS}[hidden] { display: none; }
`;
