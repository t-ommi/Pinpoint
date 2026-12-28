// Layout and style isolation of the Widget on the Demo_Site (Req 10.9, 11.3, 16.8, 18.10).
//
// - With Review_Mode on, hovering host page elements draws the Highlighter outline but leaves
//   every host element's rectangle and the document's scroll size unchanged.
// - Host page CSS does not change the Widget's computed styles inside its shadow roots, and the
//   Widget's styles do not change the computed styles of host page elements.
//
// Every test registers its own Users (fixtures.ts), so runs never share data and stay under the
// per-User write limit.
import { randomUUID } from "node:crypto";
import type { Anchor } from "@pinpoint/shared";
import type { Page } from "@playwright/test";
import { e2eUrls } from "../playwright.config";
import { expect, test } from "./support/fixtures";

const CTA = 'a[data-review-id="hero-cta"]';
/** `HIGHLIGHT_CLASS` in packages/annotation/src/styles.ts. */
const HIGHLIGHT_CLASS = "pp-highlight";
const WIDGET_TAGS = ["pinpoint-root", "pinpoint-launcher"];

const CTA_ANCHOR: Anchor = {
  version: 1,
  tagName: "a",
  selector: CTA,
  stableAttributes: { "data-review-id": "hero-cta" },
  ariaLabel: null,
  textExcerpt: "Meet the team",
  relativeX: 0.5,
  relativeY: 0.5,
  viewportWidth: 1280,
  viewportHeight: 720,
};

/** Computed style properties compared on host page and Widget elements. */
const STYLE_PROPERTIES = [
  "color",
  "background-color",
  "font-family",
  "font-size",
  "font-weight",
  "line-height",
  "display",
  "position",
  "margin-top",
  "margin-left",
  "padding-top",
  "padding-left",
  "border-top-width",
  "box-sizing",
  "width",
  "height",
  "outline-style",
  "cursor",
];

/**
 * Document-relative rectangle of every host page element, plus the document scroll size.
 * Measured at scroll 0 (then restored): the sticky Demo_Site header's document position follows
 * the scroll, and hovering a target may scroll it into view.
 */
function hostLayout(page: Page) {
  return page.evaluate((widgetTags) => {
    const { scrollX, scrollY } = window;
    window.scrollTo({ left: 0, top: 0, behavior: "instant" });
    const rects = [...document.querySelectorAll("body *")]
      .filter((el) => !widgetTags.includes(el.tagName.toLowerCase()))
      .map((el) => {
        // Elements without boxes (display: none) report 0,0 in viewport coordinates.
        if (el.getClientRects().length === 0) return [el.tagName, "no box"];
        const r = el.getBoundingClientRect();
        return [
          el.tagName,
          Math.round((r.left + window.scrollX) * 100) / 100,
          Math.round((r.top + window.scrollY) * 100) / 100,
          Math.round(r.width * 100) / 100,
          Math.round(r.height * 100) / 100,
        ];
      });
    const root = document.documentElement;
    const layout = { rects, scrollWidth: root.scrollWidth, scrollHeight: root.scrollHeight };
    window.scrollTo({ left: scrollX, top: scrollY, behavior: "instant" });
    return layout;
  }, WIDGET_TAGS);
}

/** Computed styles of every host page element (the Widget hosts excluded), in document order. */
function hostStyles(page: Page) {
  return page.evaluate(
    ({ widgetTags, properties }) =>
      [document.documentElement, ...document.querySelectorAll("html *")]
        .filter((el) => !widgetTags.includes(el.tagName.toLowerCase()))
        .filter((el) => !["SCRIPT", "STYLE", "LINK", "META", "TITLE", "HEAD"].includes(el.tagName))
        .map((el) => {
          const style = getComputedStyle(el);
          return [el.tagName, ...properties.map((p) => style.getPropertyValue(p))].join("|");
        }),
    { widgetTags: WIDGET_TAGS, properties: STYLE_PROPERTIES },
  );
}

/** Computed styles of the Widget controls inside the shadow roots, keyed by control. */
function widgetStyles(page: Page) {
  return page.evaluate((properties) => {
    const launcher = document.querySelector("pinpoint-launcher")?.shadowRoot;
    const root = document.querySelector("pinpoint-root")?.shadowRoot;
    const controls: [string, Element | null | undefined][] = [
      ["launcher button", launcher?.querySelector("button")],
      ["pin", root?.querySelector(".pp-pin")],
      ["panel toggle", root?.querySelector(".pp-panel-toggle")],
      ["panel body", root?.querySelector(".pp-panel-body")],
      ["panel item", root?.querySelector(".pp-panel-item")],
    ];
    return Object.fromEntries(
      controls.map(([name, el]) => {
        if (!el) return [name, null];
        const style = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return [
          name,
          {
            ...Object.fromEntries(properties.map((p) => [p, style.getPropertyValue(p)])),
            rect: [rect.width, rect.height].map((n) => Math.round(n * 100) / 100),
          },
        ];
      }),
    );
  }, STYLE_PROPERTIES);
}

test("the Highlighter leaves host element rectangles and the document scroll size unchanged", async ({
  page,
  owner,
  createDemoProject,
  prepareDemo,
}) => {
  const project = await createDemoProject(owner);
  await prepareDemo(page, owner, project.id);
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto(e2eUrls.demoUrl);
  const launcher = page.locator("pinpoint-launcher").getByRole("button");
  await expect(launcher).toHaveText("Start review");
  const before = await hostLayout(page);

  await launcher.click();
  await expect(launcher).toHaveText("Stop review");
  const outline = page.locator("pinpoint-root").locator(`.${HIGHLIGHT_CLASS}`);
  const targets = [CTA, ".hero h1", ".features .feature", "#contact-name", ".site-footer p"];
  for (const selector of targets) {
    await page.locator(selector).first().hover();
    await expect(outline, selector).toBeVisible();
    expect(await hostLayout(page), selector).toEqual(before);
  }
});

test("host page CSS does not reach the Widget, and Widget styles do not reach the host page", async ({
  browser,
  owner,
  createDemoProject,
  prepareDemo,
}) => {
  const project = await createDemoProject(owner);
  await owner.api.createFeedback(project.id, {
    pageUrl: new URL("/", e2eUrls.demoUrl).href,
    title: `Isolation ${randomUUID().slice(0, 8)}`,
    body: "Created by the style isolation acceptance test.",
    category: "Design",
    anchor: CTA_ANCHOR,
  });
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  try {
    await prepareDemo(context, owner, project.id);

    // The host page without the Widget: `widget.js` is not loaded.
    const plain = await context.newPage();
    await plain.route(new URL("/widget.js", e2eUrls.appUrl).href, (route) => route.abort());
    await plain.goto(e2eUrls.demoUrl);
    await plain.waitForLoadState("networkidle");
    await expect(plain.locator("pinpoint-launcher")).toHaveCount(0);
    const plainStyles = await hostStyles(plain);

    // The same page with the Widget loaded, its Pin rendered and the In_Page_Panel open.
    const page = await context.newPage();
    await page.goto(e2eUrls.demoUrl);
    const root = page.locator("pinpoint-root");
    await expect(root.locator(".pp-pin")).toBeVisible();
    const panel = root.getByRole("region", { name: "Pinpoint feedback" });
    await panel.getByRole("button", { name: /^Feedback/ }).click();
    await expect(root.locator(".pp-panel-item")).toBeVisible();
    // The pointer rests away from every element, as on the plain page.
    await page.mouse.move(0, 0);

    // Req 10.9, 16.8: Widget styles do not change host page elements.
    expect(await hostStyles(page)).toEqual(plainStyles);

    // Host page CSS that targets everything, with `!important`, does not change the Widget.
    const widgetBefore = await widgetStyles(page);
    expect(Object.values(widgetBefore).every((s) => s !== null)).toBe(true);
    await page.addStyleTag({
      content: [
        "* { color: red !important; font-size: 40px !important; font-family: serif !important;",
        "  background: yellow !important; padding: 30px !important; margin: 30px !important;",
        "  border: 5px dashed green !important; line-height: 3 !important;",
        "  display: inline !important; box-sizing: content-box !important; }",
        "button { width: 500px !important; height: 200px !important; }",
      ].join("\n"),
    });
    // The host page did change, so the rule applied.
    await expect
      .poll(() => page.locator("h1").evaluate((el) => getComputedStyle(el).fontSize))
      .toBe("40px");
    expect(await widgetStyles(page)).toEqual(widgetBefore);
  } finally {
    await context.close();
  }
});
