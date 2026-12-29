// Unit tests for Demo_Site page behavior (Req 33.3, 33.4, 33.7, 33.8).
// The page HTML comes in through Vite `?raw` imports, so the tests need neither a Node builtin
// in the jsdom environment nor a particular working directory.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import INDEX_HTML from "../index.html?raw";
import {
  CLICK_LOG_ID,
  CTA_CLICK_FLAG,
  CTA_SELECTOR,
  FORM_CONFIRMATION_ID,
  FORM_ID,
  ORDER_PARAM,
  REMOVE_CTA_PLACEHOLDER,
  REMOVE_CTA_VALUE,
  REVERSED_ORDER_VALUE,
  TEST_SWITCH_PARAM,
  handleFormSubmit,
  initDemoPage,
  injectRemoveCtaScript,
  isRemoveCtaEnabled,
  isReversedOrder,
  recordCtaClick,
  removeCta,
  removeCtaEarlyScript,
  reverseSections,
  showStoredCtaClick,
} from "./page";

const SWITCH_ON = `?${TEST_SWITCH_PARAM}=${REMOVE_CTA_VALUE}`;

/** Loads index.html into the jsdom document. Inline scripts are not run by innerHTML. */
function loadIndex(): void {
  const doc = new DOMParser().parseFromString(INDEX_HTML, "text/html");
  document.head.innerHTML = doc.head.innerHTML;
  document.body.innerHTML = doc.body.innerHTML;
}

const clickLog = () => document.getElementById(CLICK_LOG_ID) as HTMLElement;
const confirmation = () => document.getElementById(FORM_CONFIRMATION_ID) as HTMLElement;
const form = () => document.getElementById(FORM_ID) as HTMLFormElement;
const cta = () => document.querySelector<HTMLAnchorElement>(CTA_SELECTOR);

/** Body markup with the CTA removed from a fresh copy of index.html. */
function bodyWithoutCta(): string {
  const doc = new DOMParser().parseFromString(INDEX_HTML, "text/html");
  doc.querySelector(CTA_SELECTOR)?.remove();
  return doc.body.innerHTML;
}

beforeEach(() => {
  loadIndex();
  sessionStorage.clear();
  history.replaceState(null, "", "/");
});

afterEach(() => {
  sessionStorage.clear();
  history.replaceState(null, "", "/");
});

describe("index.html", () => {
  it("contains the hero CTA, click log, form and hidden confirmation", () => {
    expect(cta()?.getAttribute("href")).toBe("/about.html");
    expect(clickLog().textContent).toBe("");
    expect(form().querySelector('input[type="text"]')).not.toBeNull();
    expect(form().querySelector('button[type="submit"]')).not.toBeNull();
    expect(confirmation().hidden).toBe(true);
  });

  it("has the early removal placeholder directly after the CTA", () => {
    expect(INDEX_HTML).toContain(REMOVE_CTA_PLACEHOLDER);
    expect(cta()?.nextSibling?.nextSibling?.nodeType).toBe(Node.COMMENT_NODE);
  });
});

describe("hero CTA click log", () => {
  it("recordCtaClick writes a visible entry and stores the timestamp", () => {
    const at = new Date("2025-01-02T03:04:05.000Z");
    recordCtaClick(document, sessionStorage, at);
    expect(clickLog().textContent).toBe(`Hero CTA clicked at ${at.toISOString()}`);
    expect(clickLog().dataset.clicked).toBe("true");
    expect(sessionStorage.getItem(CTA_CLICK_FLAG)).toBe(at.toISOString());
  });

  it("showStoredCtaClick shows a click recorded before navigation", () => {
    sessionStorage.setItem(CTA_CLICK_FLAG, "2025-01-02T03:04:05.000Z");
    showStoredCtaClick(document, sessionStorage);
    expect(clickLog().textContent).toBe("Hero CTA clicked at 2025-01-02T03:04:05.000Z");
    expect(clickLog().dataset.clicked).toBe("true");
  });

  it("showStoredCtaClick leaves the log empty when nothing was recorded", () => {
    showStoredCtaClick(document, sessionStorage);
    expect(clickLog().textContent).toBe("");
    expect(clickLog().dataset.clicked).toBeUndefined();
  });

  it("clicking the CTA runs the handler and does not cancel navigation", () => {
    initDemoPage({ document, location, sessionStorage });
    let navigationAllowed: boolean | undefined;
    // Observes the click after the page handler, then stops jsdom from trying to navigate.
    const observe = (event: Event) => {
      navigationAllowed = !event.defaultPrevented;
      event.preventDefault();
    };
    document.addEventListener("click", observe);
    try {
      cta()?.click();
    } finally {
      document.removeEventListener("click", observe);
    }

    expect(navigationAllowed).toBe(true);
    expect(clickLog().dataset.clicked).toBe("true");
    expect(clickLog().textContent).toMatch(/^Hero CTA clicked at \d{4}-\d{2}-\d{2}T/);
    expect(sessionStorage.getItem(CTA_CLICK_FLAG)).not.toBeNull();
  });

  it("initDemoPage shows a click stored on the previous page", () => {
    sessionStorage.setItem(CTA_CLICK_FLAG, "2025-01-02T03:04:05.000Z");
    initDemoPage({ document, location, sessionStorage });
    expect(clickLog().textContent).toBe("Hero CTA clicked at 2025-01-02T03:04:05.000Z");
  });
});

describe("form confirmation", () => {
  it("handleFormSubmit prevents the reload and shows a confirmation with the name", () => {
    (form().elements.namedItem("name") as HTMLInputElement).value = "  Ada  ";
    const event = new Event("submit", { cancelable: true });
    handleFormSubmit(document, form(), event);
    expect(event.defaultPrevented).toBe(true);
    expect(confirmation().hidden).toBe(false);
    expect(confirmation().textContent).toBe("Thanks, Ada. Your message was received.");
  });

  it("handleFormSubmit shows a generic confirmation when the name is empty", () => {
    const event = new Event("submit", { cancelable: true });
    handleFormSubmit(document, form(), event);
    expect(event.defaultPrevented).toBe(true);
    expect(confirmation().hidden).toBe(false);
    expect(confirmation().textContent).toBe("Thanks. Your message was received.");
  });

  it("submitting the wired form stays on the page and shows the confirmation", () => {
    initDemoPage({ document, location, sessionStorage });
    (form().elements.namedItem("name") as HTMLInputElement).value = "Grace";
    let defaultPrevented: boolean | undefined;
    const observe = (event: Event) => {
      defaultPrevented = event.defaultPrevented;
    };
    document.addEventListener("submit", observe);
    try {
      form().requestSubmit();
    } finally {
      document.removeEventListener("submit", observe);
    }

    expect(defaultPrevented).toBe(true);
    expect(location.pathname).toBe("/");
    expect(confirmation().hidden).toBe(false);
    expect(confirmation().textContent).toBe("Thanks, Grace. Your message was received.");
  });
});

describe("remove-CTA test switch", () => {
  it("isRemoveCtaEnabled is true only for the remove-cta value", () => {
    expect(isRemoveCtaEnabled(SWITCH_ON)).toBe(true);
    expect(
      isRemoveCtaEnabled(`?a=1&${TEST_SWITCH_PARAM}=other&${TEST_SWITCH_PARAM}=remove-cta`),
    ).toBe(true);
    expect(isRemoveCtaEnabled("")).toBe(false);
    expect(isRemoveCtaEnabled("?a=1")).toBe(false);
    expect(isRemoveCtaEnabled(`?${TEST_SWITCH_PARAM}=`)).toBe(false);
    expect(isRemoveCtaEnabled(`?${TEST_SWITCH_PARAM}=other`)).toBe(false);
  });

  it("removeCta removes the CTA once and reports whether it did", () => {
    expect(removeCta(document)).toBe(true);
    expect(cta()).toBeNull();
    expect(removeCta(document)).toBe(false);
  });

  it("switch on: initDemoPage leaves the CTA out and keeps every other element", () => {
    history.replaceState(null, "", `/${SWITCH_ON}`);
    initDemoPage({ document, location, sessionStorage });
    expect(cta()).toBeNull();
    expect(document.body.innerHTML).toBe(bodyWithoutCta());
  });

  it("switch off or not set: initDemoPage renders the CTA", () => {
    for (const search of ["", "?a=1", `?${TEST_SWITCH_PARAM}=other`]) {
      loadIndex();
      history.replaceState(null, "", `/${search}`);
      initDemoPage({ document, location, sessionStorage });
      expect(cta()?.textContent).toBe("Meet the team");
    }
  });

  it("reloading without the switch restores the CTA", () => {
    history.replaceState(null, "", `/${SWITCH_ON}`);
    initDemoPage({ document, location, sessionStorage });
    expect(cta()).toBeNull();

    loadIndex();
    history.replaceState(null, "", "/");
    initDemoPage({ document, location, sessionStorage });
    expect(cta()).not.toBeNull();
  });

  it("the window.__demo hook removes the CTA after load", () => {
    const hooks = initDemoPage({ document, location, sessionStorage });
    expect(cta()).not.toBeNull();
    expect(hooks.removeCta()).toBe(true);
    expect(cta()).toBeNull();
    expect(hooks.removeCta()).toBe(false);
  });
});

describe("sticky site header", () => {
  // The `position: sticky` rule is in styles.css; the Acceptance_Suite checks it in a browser.
  it("wraps the main navigation in a header with a stable review id", () => {
    const header = document.querySelector('header[data-review-id="site-header"]');
    expect(header?.classList.contains("site-header")).toBe(true);
    expect(header?.querySelector('nav[aria-label="Main"]')).not.toBeNull();
  });
});

describe("?order=reversed", () => {
  const sectionOrder = () =>
    Array.from(document.querySelectorAll("main > section"), (section) => section.className);

  it("isReversedOrder is true only for the reversed value", () => {
    expect(isReversedOrder(`?${ORDER_PARAM}=${REVERSED_ORDER_VALUE}`)).toBe(true);
    expect(isReversedOrder(`?a=1&${ORDER_PARAM}=x&${ORDER_PARAM}=reversed`)).toBe(true);
    expect(isReversedOrder("")).toBe(false);
    expect(isReversedOrder(`?${ORDER_PARAM}=`)).toBe(false);
    expect(isReversedOrder(`?${ORDER_PARAM}=normal`)).toBe(false);
  });

  it("initDemoPage swaps features and contact and keeps their content", () => {
    const features = document.querySelector("main > section.features")?.outerHTML;
    const contact = document.querySelector("main > section.contact")?.outerHTML;
    history.replaceState(null, "", `/?${ORDER_PARAM}=${REVERSED_ORDER_VALUE}`);
    initDemoPage({ document, location, sessionStorage });
    expect(sectionOrder()).toEqual(["hero", "contact", "features"]);
    expect(document.querySelector("main > section.features")?.outerHTML).toBe(features);
    expect(document.querySelector("main > section.contact")?.outerHTML).toBe(contact);
  });

  it("keeps the source order without the parameter", () => {
    initDemoPage({ document, location, sessionStorage });
    expect(sectionOrder()).toEqual(["hero", "features", "contact"]);
  });

  it("reverseSections swaps once and leaves pages without both sections alone", () => {
    expect(reverseSections(document)).toBe(true);
    expect(reverseSections(document)).toBe(false);
    expect(sectionOrder()).toEqual(["hero", "contact", "features"]);

    document.querySelector("main > section.contact")?.remove();
    expect(reverseSections(document)).toBe(false);
  });
});

describe("early removal script", () => {
  /** Runs the generated inline script against the jsdom globals. */
  function runEarlyScript(): void {
    const match = /^<script>([\s\S]*)<\/script>$/.exec(removeCtaEarlyScript());
    expect(match).not.toBeNull();
    new Function(match?.[1] ?? "")();
  }

  it("injectRemoveCtaScript replaces the placeholder with the script", () => {
    const html = injectRemoveCtaScript(INDEX_HTML);
    expect(html).not.toContain(REMOVE_CTA_PLACEHOLDER);
    expect(html).toContain(removeCtaEarlyScript());
    expect(html.indexOf(removeCtaEarlyScript())).toBeGreaterThan(
      html.indexOf('data-review-id="hero-cta"'),
    );
  });

  it("removes the CTA when the switch is on", () => {
    history.replaceState(null, "", `/${SWITCH_ON}`);
    runEarlyScript();
    expect(cta()).toBeNull();
    expect(document.body.innerHTML).toBe(bodyWithoutCta());
  });

  it("keeps the CTA when the switch is off", () => {
    history.replaceState(null, "", `/?${TEST_SWITCH_PARAM}=other`);
    runEarlyScript();
    expect(cta()).not.toBeNull();
  });
});
