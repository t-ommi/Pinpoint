// Pinpoint_UI_Root: a `<pinpoint-root>` host on `document.documentElement` with a closed shadow
// root. The host and its overlay are fixed and `pointer-events: none`, so host page layout,
// scroll size and pointer targets stay unchanged (Req 11.3, 18.10). Interactive children opt
// back in with the interactive class.
import { el } from "./dom";
import { BASE_STYLES, HOST_DECLARATIONS, OVERLAY_CLASS } from "./styles";

export const UI_ROOT_TAG = "pinpoint-root";

export interface UiRoot {
  readonly doc: Document;
  readonly host: HTMLElement;
  /** Closed shadow root; only reachable through this object. */
  readonly shadow: ShadowRoot;
  /** Fixed, full-viewport layer for the Highlighter and Pins. */
  readonly overlay: HTMLDivElement;
  /** Removes the host (and everything inside it) from the document. Idempotent. */
  remove(): void;
}

export function createUiRoot(doc: Document): UiRoot {
  const host = doc.createElement(UI_ROOT_TAG);
  for (const [name, value] of HOST_DECLARATIONS) host.style.setProperty(name, value, "important");
  const shadow = host.attachShadow({ mode: "closed" });
  const style = el(doc, "style", { text: BASE_STYLES });
  const overlay = el(doc, "div", { className: OVERLAY_CLASS, attrs: { "aria-hidden": "true" } });
  shadow.append(style, overlay);
  doc.documentElement.appendChild(host);
  return {
    doc,
    host,
    shadow,
    overlay,
    remove() {
      host.remove();
    },
  };
}

function isShadowRoot(node: Node): node is ShadowRoot {
  return node.nodeType === 11 && "host" in node;
}

/**
 * True when `target` is the UiRoot host or anything inside it, including nodes in the closed
 * shadow tree. For events, `composedPath()` is used, which contains the host even when the real
 * target is hidden inside the closed shadow root.
 */
export function isInsideUiRoot(root: UiRoot, target: Node | Event | null | undefined): boolean {
  if (target == null) return false;
  if (!("nodeType" in target)) {
    if (target.composedPath().includes(root.host)) return true;
    const t = target.target;
    return t != null && "nodeType" in t && isInsideUiRoot(root, t as Node);
  }
  let node: Node = target;
  for (;;) {
    if (node === root.host || root.host.contains(node)) return true;
    const top = node.getRootNode();
    if (top === root.shadow) return true;
    if (!isShadowRoot(top)) return false;
    node = top.host;
  }
}
