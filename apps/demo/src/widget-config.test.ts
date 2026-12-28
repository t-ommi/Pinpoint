// Unit tests for build-time Widget_Snippet injection (Req 33.5, 33.6).
// The page HTML comes in through Vite `?raw` imports, so the tests need neither a Node builtin
// in the jsdom environment nor a particular working directory.
import { describe, expect, it } from "vitest";
import ABOUT_HTML from "../about.html?raw";
import INDEX_HTML from "../index.html?raw";
import {
  CONFIG_NOTICE_ID,
  LEGACY_WIDGET_PATH,
  PROJECT_ID_VAR,
  WIDGET_SRC_PARAM,
  WIDGET_URL_VAR,
  escapeHtml,
  injectWidget,
  parseWidgetSrc,
  renderConfigNotice,
  renderWidgetSnippet,
  resolveWidgetConfig,
  widgetSrcOverride,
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

describe("parseWidgetSrc", () => {
  it.each([LEGACY_WIDGET_PATH, "/widget.js", "/a_b/c-d/widget.v2.js"])("accepts %s", (value) => {
    expect(parseWidgetSrc(value)).toBe(value);
  });

  it.each([
    null,
    undefined,
    "",
    "widget.js",
    "legacy/widget.js",
    "//evil.example/widget.js",
    "/\\evil.example/widget.js",
    "http://localhost:3000/widget.js",
    "https://evil.example/widget.js",
    "javascript:alert(1)//.js",
    "data:text/javascript,alert(1)//.js",
    "/legacy/../widget.js",
    "/./widget.js",
    "/.hidden/widget.js",
    "/legacy//widget.js",
    "/legacy/widget.js?x=1",
    "/legacy/widget.js#x",
    "/legacy/%2e%2e/widget.js",
    "/legacy/widget.css",
    '/x.js"><script>alert(1)</script>.js',
    " /legacy/widget.js",
  ])("rejects %j", (value) => {
    expect(parseWidgetSrc(value)).toBeNull();
  });
});

describe("widgetSrcOverride", () => {
  const request = (value: string) => `/?${WIDGET_SRC_PARAM}=${encodeURIComponent(value)}`;

  it("returns the validated path outside production", () => {
    expect(widgetSrcOverride(request(LEGACY_WIDGET_PATH), "development")).toBe(LEGACY_WIDGET_PATH);
    expect(widgetSrcOverride(`/about.html?a=1&${WIDGET_SRC_PARAM}=/w.js`, "test")).toBe("/w.js");
  });

  it("is always null in production", () => {
    expect(widgetSrcOverride(request(LEGACY_WIDGET_PATH), "production")).toBeNull();
  });

  it("is null without a single valid value", () => {
    expect(widgetSrcOverride(undefined, "development")).toBeNull();
    expect(widgetSrcOverride("/", "development")).toBeNull();
    expect(widgetSrcOverride(request("https://evil.example/widget.js"), "development")).toBeNull();
    expect(
      widgetSrcOverride(`/?${WIDGET_SRC_PARAM}=/a.js&${WIDGET_SRC_PARAM}=/b.js`, "development"),
    ).toBeNull();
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

  it("uses a valid widgetSrc override in place of the configured widget URL", () => {
    const doc = parse(injectWidget(INDEX_HTML, fullEnv, { widgetSrc: LEGACY_WIDGET_PATH }));
    const scripts = doc.head.querySelectorAll("script[data-project-id]");
    expect(scripts).toHaveLength(1);
    expect(scripts[0]?.getAttribute("src")).toBe(LEGACY_WIDGET_PATH);
    expect(scripts[0]?.getAttribute("data-project-id")).toBe(PROJECT_ID);
  });

  it("ignores an invalid override and an override without configuration", () => {
    const doc = parse(injectWidget(INDEX_HTML, fullEnv, { widgetSrc: "//evil.example/x.js" }));
    expect(doc.querySelector("script[data-project-id]")?.getAttribute("src")).toBe(WIDGET_URL);

    const missing = parse(injectWidget(INDEX_HTML, {}, { widgetSrc: LEGACY_WIDGET_PATH }));
    expect(missing.querySelector("script[data-project-id]")).toBeNull();
    expect(missing.getElementById(CONFIG_NOTICE_ID)).not.toBeNull();
  });

  it("throws when the page has no </head> or <body>", () => {
    expect(() => injectWidget("<p>no head</p>", fullEnv)).toThrow(/<\/head>/);
    expect(() => injectWidget("<p>no body</p>", {})).toThrow(/<body>/);
  });
});
