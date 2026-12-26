// Provisional shadow root stylesheet. Task 14.1 replaces these literal values with the shared
// design tokens. Everything lives inside the shadow root, so host page styles do not change the
// Pinpoint UI and these rules do not reach host page elements (Req 10.9, 16.8).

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
`;
