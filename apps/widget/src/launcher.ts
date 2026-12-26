// Launcher button (Req 10.1, 10.7, 10.8, 10.9, 30.4). It lives in its own `<pinpoint-launcher>`
// host with a closed shadow root, because the Annotation_Package does not expose its UiRoot.
// Every node is built with createElement and textContent; no HTML strings are parsed.
//
// The Annotation_Package's ClickInterceptor stops pointer and mouse events on `document` in the
// capture phase while Review_Mode is on, and it only exempts its own UiRoot. The launcher
// therefore handles its events in a `window` capture listener, which runs before any document
// listener, and stops their propagation there. The host, its container and the message have
// `pointer-events: none`, so a pointer event targeting the host always hit the button, and the
// button is the only focusable element, so a click on the host came from the button.

export const LAUNCHER_TAG = "pinpoint-launcher";

export type LauncherState = "signed-out" | "ready" | "reviewing";

export const LAUNCHER_LABELS: Record<LauncherState, string> = {
  "signed-out": "Sign in to review",
  ready: "Start review",
  reviewing: "Stop review",
};

/** Events stopped at the window so host page and Review_Mode listeners never see them. */
const SHIELDED_EVENTS = [
  "pointerdown",
  "mousedown",
  "pointerup",
  "mouseup",
  "click",
  "pointermove",
  "pointerover",
  "mouseover",
  "focusin",
] as const;

const HOST_DECLARATIONS: ReadonlyArray<readonly [string, string]> = [
  ["all", "initial"],
  ["display", "block"],
  ["position", "fixed"],
  ["right", "16px"],
  ["bottom", "16px"],
  ["pointer-events", "none"],
  ["z-index", "2147483647"],
];

// Provisional values; task 14.1 replaces them with the shared design tokens.
const STYLES = `
:host { all: initial; }
*, *::before, *::after { box-sizing: border-box; }
.pp-launcher {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
  pointer-events: none;
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  font-size: 14px;
  line-height: 1.4;
  color: #111827;
}
.pp-launcher-button {
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  padding: 8px 14px 8px 10px;
  border: 1px solid #2563eb;
  border-radius: 999px;
  background: #ffffff;
  color: #111827;
  font: 600 14px/1.2 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.2);
  cursor: pointer;
}
.pp-launcher[data-state="reviewing"] .pp-launcher-button { background: #2563eb; color: #ffffff; }
.pp-launcher-button:disabled { opacity: 0.6; cursor: default; }
.pp-launcher-button:focus-visible { outline: 2px solid #111827; outline-offset: 2px; }
.pp-launcher-logo { width: 20px; height: 20px; flex: none; }
.pp-launcher-message {
  margin: 0;
  max-width: 260px;
  padding: 6px 10px;
  border-radius: 6px;
  background: #111827;
  color: #ffffff;
  font-size: 13px;
}
.pp-launcher-message:empty { display: none; }
`;

const SVG_NS = "http://www.w3.org/2000/svg";

/** Map pin in the accent color with a white inner circle. Task 14.1 swaps in the shared logo. */
function createLogo(doc: Document): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.setAttribute("class", "pp-launcher-logo");
  const pin = doc.createElementNS(SVG_NS, "path");
  pin.setAttribute(
    "d",
    "M12 1.5a7.5 7.5 0 0 0-7.5 7.5c0 5.6 7.5 13.5 7.5 13.5S19.5 14.6 19.5 9A7.5 7.5 0 0 0 12 1.5z",
  );
  pin.setAttribute("fill", "#2563eb");
  pin.setAttribute("stroke", "#ffffff");
  pin.setAttribute("stroke-width", "1");
  const dot = doc.createElementNS(SVG_NS, "circle");
  dot.setAttribute("cx", "12");
  dot.setAttribute("cy", "9");
  dot.setAttribute("r", "3");
  dot.setAttribute("fill", "#ffffff");
  svg.append(pin, dot);
  return svg;
}

export interface LauncherOptions {
  doc: Document;
  /** The button was activated while signed out. */
  onSignIn: () => void;
  /** The button was activated while signed in; `on` is the requested Review_Mode. */
  onToggleReview: (on: boolean) => void;
}

export interface Launcher {
  readonly host: HTMLElement;
  /** The button inside the closed shadow root, exposed for the integration and tests. */
  readonly button: HTMLButtonElement;
  readonly state: LauncherState;
  /** Text of the status message, or "" when none is shown. */
  readonly message: string;
  setSignedIn(signedIn: boolean): void;
  setReviewMode(on: boolean): void;
  setBusy(busy: boolean): void;
  showMessage(text: string | null): void;
  /** Removes the host and the window listeners. Idempotent. */
  destroy(): void;
}

export function createLauncher(options: LauncherOptions): Launcher {
  const { doc, onSignIn, onToggleReview } = options;
  const view = doc.defaultView;
  if (view === null) throw new Error("The launcher needs a document with a window.");

  const host = doc.createElement(LAUNCHER_TAG);
  for (const [name, value] of HOST_DECLARATIONS) host.style.setProperty(name, value, "important");
  const shadow = host.attachShadow({ mode: "closed" });
  const style = doc.createElement("style");
  style.textContent = STYLES;
  const container = doc.createElement("div");
  container.className = "pp-launcher";
  const message = doc.createElement("p");
  message.className = "pp-launcher-message";
  message.setAttribute("role", "status");
  const button = doc.createElement("button");
  button.type = "button";
  button.className = "pp-launcher-button";
  const label = doc.createElement("span");
  button.append(createLogo(doc), label);
  container.append(message, button);
  shadow.append(style, container);

  let signedIn = false;
  let reviewing = false;
  let destroyed = false;

  const currentState = (): LauncherState =>
    !signedIn ? "signed-out" : reviewing ? "reviewing" : "ready";

  const render = () => {
    const state = currentState();
    container.dataset.state = state;
    label.textContent = LAUNCHER_LABELS[state];
    if (state === "signed-out") button.removeAttribute("aria-pressed");
    else button.setAttribute("aria-pressed", String(state === "reviewing"));
  };
  render();

  const activate = () => {
    if (destroyed || button.disabled) return;
    const state = currentState();
    if (state === "signed-out") onSignIn();
    else onToggleReview(state === "ready");
  };

  const listeners = new AbortController();
  const shield = (event: Event) => {
    if (!event.composedPath().includes(host)) return;
    event.stopImmediatePropagation();
    if (event.type === "click" && (event as MouseEvent).button === 0) activate();
  };
  for (const type of SHIELDED_EVENTS) {
    view.addEventListener(type, shield, { capture: true, signal: listeners.signal });
  }

  // Appended last, so a failure above leaves nothing in the page.
  doc.documentElement.appendChild(host);

  return {
    host,
    button,
    get state() {
      return currentState();
    },
    get message() {
      return message.textContent ?? "";
    },
    setSignedIn(value) {
      signedIn = value;
      if (!value) reviewing = false;
      render();
    },
    setReviewMode(on) {
      reviewing = signedIn && on;
      render();
    },
    setBusy(busy) {
      button.disabled = busy;
    },
    showMessage(text) {
      message.textContent = text ?? "";
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      listeners.abort();
      host.remove();
    },
  };
}
