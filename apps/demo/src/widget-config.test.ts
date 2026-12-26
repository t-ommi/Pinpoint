// Unit tests for build-time Widget_Snippet injection (Req 33.5, 33.6).
// The page HTML comes in through Vite `?raw` imports, so the tests need neither a Node builtin
// in the jsdom environment nor a particular working directory.
import { describe, expect, it } from "vitest";
import ABOUT_HTML from "../about.html?raw";
import INDEX_HTML from "../index.html?raw";
import {
  CONFIG_NOTICE_ID,
  PROJECT_ID_VAR,
  WIDGET_URL_VAR,
  escapeHtml,
  injectWidget,
  renderConfigNotice,
  renderWidgetSnippet,
  resolveWidgetConfig,
} from "./widget-config";

const PAGE_HTML = { "index.html": INDEX_HTML, "about.html": ABOUT_HTML } as const;
const PAGES = Object.keys(PAGE_HTML) as (keyof typeof PAGE_HTML)[];
const readPage = (name: keyof typeof PAGE_HTML) => PAGE_HTML[name];
const parse = (html: string) => new DOMParser().parseFromString(html, "text/html");

const PROJECT_ID = "proj_123";
const WIDGET_URL = "https://pinpoint.example.com/widget.js";
const fullEnv = { [PROJECT_ID_VAR]: PROJECT_ID, [WIDGET_URL_VAR]: WIDGET_URL };

describe("resolveWidgetConfig", () => {
  it("returns both values, trimmed, when present", () => {
    expect(
      resolveWidgetConfig({ [PROJECT_ID_VAR]: ` ${PROJECT_ID} `, [WIDGET_URL_VAR]: WIDGET_URL }),
    ).toEqual({ ok: true, projectId: PROJECT_ID, widgetUrl: WIDGET_URL });
  });

  it("reports each missing value by name", () => {
    expect(resolveWidgetConfig({})).toEqual({
      ok: false,
      missing: [PROJECT_ID_VAR, WIDGET_URL_VAR],
    });
    expect(resolveWidgetConfig({ [PROJECT_ID_VAR]: PROJECT_ID })).toEqual({
      ok: false,
      missing: [WIDGET_URL_VAR],
    });
    expect(resolveWidgetConfig({ [WIDGET_URL_VAR]: WIDGET_URL })).toEqual({
      ok: false,
      missing: [PROJECT_ID_VAR],
    });
  });

  it("treats empty and whitespace-only values as missing", () => {
    expect(resolveWidgetConfig({ [PROJECT_ID_VAR]: "", [WIDGET_URL_VAR]: "   " })).toEqual({
      ok: false,
      missing: [PROJECT_ID_VAR, WIDGET_URL_VAR],
    });
  });
});

describe("escapeHtml", () => {
  it("escapes HTML-significant characters", () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe(
      "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;",
    );
  });
});

describe("renderWidgetSnippet", () => {
  it("renders a deferred script tag with the widget URL and Project ID", () => {
    const script = parse(renderWidgetSnippet(PROJECT_ID, WIDGET_URL)).querySelector("script");
    expect(script?.getAttribute("src")).toBe(WIDGET_URL);
    expect(script?.dataset.projectId).toBe(PROJECT_ID);
    expect(script?.defer).toBe(true);
  });

  it("escapes values so they cannot break out of the attribute", () => {
    const doc = parse(renderWidgetSnippet(`"><img src=x>`, WIDGET_URL));
    expect(doc.querySelector("img")).toBeNull();
    expect(doc.querySelector("script")?.dataset.projectId).toBe(`"><img src=x>`);
  });
});

describe("renderConfigNotice", () => {
  it("renders a visible alert naming every missing value", () => {
    const notice = parse(renderConfigNotice([PROJECT_ID_VAR, WIDGET_URL_VAR])).getElementById(
      CONFIG_NOTICE_ID,
    );
    expect(notice?.getAttribute("role")).toBe("alert");
    expect(notice?.hidden).toBe(false);
    expect(notice?.textContent).toContain(PROJECT_ID_VAR);
    expect(notice?.textContent).toContain(WIDGET_URL_VAR);
  });
});

describe("Demo_Site page source", () => {
  it.each(PAGES)("%s contains no Project ID or widget snippet", (page) => {
    const html = readPage(page);
    expect(html).not.toContain("data-project-id");
    expect(html).not.toContain("widget.js");
  });
});

describe("injectWidget", () => {
  it.each(PAGES)("adds the Widget_Snippet to the head of %s when configured", (page) => {
    const doc = parse(injectWidget(readPage(page), fullEnv));
    const scripts = doc.head.querySelectorAll("script[data-project-id]");
    expect(scripts).toHaveLength(1);
    expect(scripts[0]?.getAttribute("src")).toBe(WIDGET_URL);
    expect(scripts[0]?.getAttribute("data-project-id")).toBe(PROJECT_ID);
    expect(doc.getElementById(CONFIG_NOTICE_ID)).toBeNull();
  });

  it.each([
    ["Project ID", { [WIDGET_URL_VAR]: WIDGET_URL }, [PROJECT_ID_VAR]],
    ["widget URL", { [PROJECT_ID_VAR]: PROJECT_ID }, [WIDGET_URL_VAR]],
    ["both values", {}, [PROJECT_ID_VAR, WIDGET_URL_VAR]],
  ])("omits the snippet and shows a notice when the %s is missing", (_label, env, missing) => {
    for (const page of PAGES) {
      const original = parse(readPage(page));
      const doc = parse(injectWidget(readPage(page), env));
      expect(doc.querySelector("script[data-project-id]")).toBeNull();

      const notice = doc.getElementById(CONFIG_NOTICE_ID);
      expect(notice?.parentElement).toBe(doc.body);
      expect(doc.body.firstElementChild).toBe(notice);
      for (const name of [PROJECT_ID_VAR, WIDGET_URL_VAR]) {
        if (missing.includes(name)) expect(notice?.textContent).toContain(name);
        else expect(notice?.textContent).not.toContain(name);
      }

      // The rest of the page still renders unchanged.
      notice?.remove();
      expect(doc.body.innerHTML.trim()).toBe(original.body.innerHTML.trim());
    }
  });

  it("throws when the page has no </head> or <body>", () => {
    expect(() => injectWidget("<p>no head</p>", fullEnv)).toThrow(/<\/head>/);
    expect(() => injectWidget("<p>no body</p>", {})).toThrow(/<body>/);
  });
});
