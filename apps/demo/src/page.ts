// Demo_Site page behavior: hero CTA click log, form confirmation, the remove-CTA test switch
// (Req 33.3, 33.4, 33.7, 33.8, 34.10) and the `?order=reversed` section swap (annotation-tools
// Req 19.11). Functions take their DOM and storage dependencies as
// arguments so they can be unit-tested in jsdom.

export const CTA_SELECTOR = 'a[data-review-id="hero-cta"]';
export const CLICK_LOG_ID = "click-log";
export const FORM_ID = "contact-form";
export const FORM_CONFIRMATION_ID = "form-confirmation";

/** Query parameter and value that remove the hero CTA (Req 33.7). */
export const TEST_SWITCH_PARAM = "pinpoint-test";
export const REMOVE_CTA_VALUE = "remove-cta";

/** `sessionStorage` key set by the CTA click handler, so the effect survives navigation. */
export const CTA_CLICK_FLAG = "pinpoint-demo:hero-cta-clicked";

/** Placeholder in `index.html` that the Vite plugin replaces with the early removal script. */
export const REMOVE_CTA_PLACEHOLDER = "<!-- pinpoint:remove-cta-early -->";

/** True when `search` (a `location.search` string) enables the remove-CTA test switch. */
export function isRemoveCtaEnabled(search: string): boolean {
  return new URLSearchParams(search).getAll(TEST_SWITCH_PARAM).includes(REMOVE_CTA_VALUE);
}

/** Removes the hero CTA from `doc`. Returns true when an element was removed. */
export function removeCta(doc: Document): boolean {
  const cta = doc.querySelector(CTA_SELECTOR);
  if (!cta) return false;
  cta.remove();
  return true;
}

/**
 * Classic inline script placed directly after the CTA in `index.html`. It runs while the parser
 * is still building the page, so the CTA is removed before first paint (Req 33.7). Generated from
 * the constants above so the switch name and selector have one definition.
 */
export function removeCtaEarlyScript(): string {
  const code =
    `if(new URLSearchParams(location.search).getAll(${JSON.stringify(TEST_SWITCH_PARAM)})` +
    `.indexOf(${JSON.stringify(REMOVE_CTA_VALUE)})!==-1){` +
    `var c=document.querySelector(${JSON.stringify(CTA_SELECTOR)});if(c)c.remove();}`;
  return `<script>${code}</script>`;
}

/** Replaces the placeholder in `html` with the early removal script. */
export function injectRemoveCtaScript(html: string): string {
  return html.split(REMOVE_CTA_PLACEHOLDER).join(removeCtaEarlyScript());
}

/** Query parameter and value that swap the `features` and `contact` sections (Req 19.11). */
export const ORDER_PARAM = "order";
export const REVERSED_ORDER_VALUE = "reversed";

/** True when `search` (a `location.search` string) asks for the reversed section order. */
export function isReversedOrder(search: string): boolean {
  return new URLSearchParams(search).getAll(ORDER_PARAM).includes(REVERSED_ORDER_VALUE);
}

/**
 * Moves `main > section.contact` before `main > section.features`. Returns true when the
 * sections were swapped; pages without both sections, or with contact already first, are left
 * unchanged.
 */
export function reverseSections(doc: Document): boolean {
  const features = doc.querySelector("main > section.features");
  const contact = doc.querySelector("main > section.contact");
  if (!features || !contact || features.parentElement !== contact.parentElement) return false;
  if (!(features.compareDocumentPosition(contact) & Node.DOCUMENT_POSITION_FOLLOWING)) {
    return false;
  }
  features.before(contact);
  return true;
}

function showClick(doc: Document, text: string): void {
  const log = doc.getElementById(CLICK_LOG_ID);
  if (!log) return;
  log.textContent = text;
  log.dataset.clicked = "true";
}

/** Records a hero CTA click in `#click-log` and in `storage`. */
export function recordCtaClick(doc: Document, storage: Storage, at: Date = new Date()): void {
  const stamp = at.toISOString();
  try {
    storage.setItem(CTA_CLICK_FLAG, stamp);
  } catch {
    // Storage can be unavailable (private mode, quota); the on-page log still records the click.
  }
  showClick(doc, `Hero CTA clicked at ${stamp}`);
}

/** Shows a click recorded on a previous page (before navigation) in `#click-log`. */
export function showStoredCtaClick(doc: Document, storage: Storage): void {
  let stamp: string | null = null;
  try {
    stamp = storage.getItem(CTA_CLICK_FLAG);
  } catch {
    return;
  }
  if (stamp) showClick(doc, `Hero CTA clicked at ${stamp}`);
}

/** Handles a form submit: no reload, visible confirmation (Req 33.4). */
export function handleFormSubmit(doc: Document, form: HTMLFormElement, event: Event): void {
  event.preventDefault();
  const confirmation = doc.getElementById(FORM_CONFIRMATION_ID);
  if (!confirmation) return;
  const name = String(new FormData(form).get("name") ?? "").trim();
  confirmation.textContent = name
    ? `Thanks, ${name}. Your message was received.`
    : "Thanks. Your message was received.";
  confirmation.hidden = false;
}

export interface DemoHooks {
  /** Removes the hero CTA after load (Req 34.10). Returns true when an element was removed. */
  removeCta(): boolean;
}

export interface DemoPageEnv {
  document: Document;
  location: Pick<Location, "search">;
  sessionStorage: Storage;
}

/** Wires the page handlers and returns the test hooks exposed as `window.__demo`. */
export function initDemoPage({ document: doc, location, sessionStorage }: DemoPageEnv): DemoHooks {
  if (isRemoveCtaEnabled(location.search)) removeCta(doc);
  // Runs before the deferred Widget script, which comes later in the document.
  if (isReversedOrder(location.search)) reverseSections(doc);

  showStoredCtaClick(doc, sessionStorage);

  // The handler does not call preventDefault, so the browser follows the link afterwards.
  doc.querySelector(CTA_SELECTOR)?.addEventListener("click", () => {
    recordCtaClick(doc, sessionStorage);
  });

  const form = doc.getElementById(FORM_ID);
  if (form instanceof HTMLFormElement) {
    form.addEventListener("submit", (event) => handleFormSubmit(doc, form, event));
  }

  return { removeCta: () => removeCta(doc) };
}
