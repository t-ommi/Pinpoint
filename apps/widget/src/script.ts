// Locating the Widget_Snippet script tag and reading its attributes (Req 2.4, 10.1, 10.2).

/** Fallback selector when `document.currentScript` is unavailable. */
export const WIDGET_SCRIPT_SELECTOR = 'script[src$="/widget.js"][data-project-id]';

export const PROJECT_ID_ATTRIBUTE = "data-project-id";

function isHtmlScript(node: unknown): node is HTMLScriptElement {
  return (
    typeof node === "object" &&
    node !== null &&
    (node as Element).nodeType === 1 &&
    (node as Element).localName === "script" &&
    typeof (node as HTMLScriptElement).src === "string"
  );
}

/** `document.currentScript` when it is an HTML script element, else the first matching tag. */
export function findWidgetScript(
  doc: Document,
  currentScript: HTMLOrSVGScriptElement | null | undefined,
): HTMLScriptElement | null {
  if (isHtmlScript(currentScript)) return currentScript;
  const found = doc.querySelector(WIDGET_SCRIPT_SELECTOR);
  return isHtmlScript(found) ? found : null;
}

/**
 * The resolved `src` of the script. The `src` property is the attribute resolved against the
 * document base URL, which is what the browser fetched. An absent attribute gives null.
 */
export function scriptSrc(script: HTMLScriptElement): string | null {
  return script.hasAttribute("src") ? script.src : null;
}

/** The trimmed Project ID, or null when the attribute is missing, empty or only whitespace. */
export function readProjectId(script: HTMLScriptElement): string | null {
  const value = script.getAttribute(PROJECT_ID_ATTRIBUTE)?.trim() ?? "";
  return value === "" ? null : value;
}
