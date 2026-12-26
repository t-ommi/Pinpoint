// Notice: a short message inside the Pinpoint_UI_Root, announced as a status message without
// moving focus (Req 13.9, 29.10). Text is set through `textContent` only.
import { el } from "./dom";
import { NOTICE_CLASS } from "./styles";
import type { UiRoot } from "./ui-root";

/** Shown when the Anchor_Generator cannot produce an Anchor (Req 13.9). */
export const SELECTION_ERROR_MESSAGE =
  "This element cannot be selected. Choose another element nearby.";

/** How long a notice stays visible, in milliseconds. */
export const NOTICE_DURATION_MS = 6000;

export interface Notice {
  readonly element: HTMLElement;
  show(text: string, tone?: "info" | "error"): void;
  hide(): void;
  destroy(): void;
}

export function createNotice(ui: UiRoot): Notice {
  const node = el(ui.doc, "div", {
    className: NOTICE_CLASS,
    attrs: { role: "status", "aria-live": "polite", "data-tone": "info" },
  });
  node.hidden = true;
  ui.shadow.appendChild(node);
  let timer: ReturnType<typeof setTimeout> | undefined;

  const hide = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    node.hidden = true;
    node.textContent = "";
  };

  return {
    element: node,
    show(text, tone = "info") {
      if (timer !== undefined) clearTimeout(timer);
      node.setAttribute("data-tone", tone);
      node.textContent = text;
      node.hidden = false;
      timer = setTimeout(hide, NOTICE_DURATION_MS);
    },
    hide,
    destroy() {
      hide();
      node.remove();
    },
  };
}
