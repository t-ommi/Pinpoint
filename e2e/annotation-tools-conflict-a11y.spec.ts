// annotation-tools acceptance scenarios for conflicts, accessibility, cleanup and painting
// performance on the Demo_Site:
//
// - Two reviewers open the same Area_Feedback in two browser contexts. The first saves a
//   Markup_Edit; the second saves, sees the conflict, chooses "Keep mine", and both see the
//   second reviewer's Markup after a reload (Req 20.13).
// - Area and Arrow Markup created with the keyboard only, with axe scans of the tool bar, the
//   Composer and the ConflictDialog (Req 1.5, 13.1, 13.2).
// - Review_Mode off after drawing a Lasso leaves no PaintSurface or Paint_Layer, no extra
//   window or document listener, and host links, forms and pointer handlers working (Req 1.7,
//   12.2).
// - 50 Lassos drawn under 4x CPU throttling cause no long task over 50 ms (Req 12.1). Chromium
//   only: throttling and listener reads use the DevTools protocol.
//
// Every test creates its own Project, so the Feedback it creates is the only Feedback on the
// page and gets Pin number 1 (fixtures.ts).
import { randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import type { CDPSession, Page, TestInfo } from "@playwright/test";
import { e2eUrls } from "../playwright.config";
import { expect, test } from "./support/fixtures";
import {
  annotationTools,
  boxDistance,
  centerOf,
  composerDialog,
  drawArrow,
  feedbackPanel,
  launcherButton,
  mapPoint,
  measureMarkup,
  drawLasso,
  parseArea,
  pinFor,
  pinpointRoot,
  pointDistance,
  rect,
  toolButton,
  type Box,
  type Point,
} from "./support/markup";

const HERO = "section.hero";
const HERO_HEADING = "section.hero h1";
const CTA = 'a[data-review-id="hero-cta"]';
/** Class names from packages/annotation/src/styles.ts. */
const KEYBOARD_MARKUP_CLASS = "pp-keyboard-markup";
const KEYBOARD_RECT_CLASS = "pp-keyboard-rect";
const KEYBOARD_POINT_CLASS = "pp-keyboard-point";
const PAINT_SURFACE_CLASS = "pp-paint-surface";
const PAINT_LAYER_CLASS = "pp-paint-layer";
const CONFLICT_GHOST_CLASS = "pp-conflict-ghost";
/** `KEY_STEP_PX` in packages/annotation/src/paint/keyboard-markup.ts. */
const KEY_STEP_PX = 8;
/** `--pp-focus-ring-width` in packages/shared design tokens. */
const FOCUS_RING_WIDTH = "2px";
/** `CONFLICT_TEXT.heading` in packages/annotation/src/conflict.ts. */
const CONFLICT_HEADING = "Someone else changed this markup.";
/** Allowed gap between drawn Markup and the stored geometry: 4 px simplification plus rounding. */
const SHAPE_TOLERANCE_PX = 6;
/** Allowed gap between an Arrow's drawn box and its end points (shaft and head widths). */
const ARROW_TOLERANCE_PX = 10;
/** Req 12.1: no main-thread task over 50 ms while painting. */
const LONG_TASK_MS = 50;
const LASSO_COUNT = 50;
/** Performance runs; see the performance test. */
const PERF_ATTEMPTS = 2;

const shortId = () => randomUUID().slice(0, 8);

type FeedbackBody = {
  id: string;
  anchor: { selector?: string } | null;
  area?: unknown;
  markupVersion?: number;
};

async function startReview(page: Page): Promise<void> {
  const launcher = launcherButton(page);
  await expect(launcher).toHaveText("Start review");
  await launcher.click();
  await expect(launcher).toHaveText("Stop review");
  await expect(annotationTools(page)).toBeVisible();
}

/** A closed rectangle over the left part of the hero heading, as viewport points. */
async function headingLasso(page: Page): Promise<Point[]> {
  const h1 = await rect(page.locator(HERO_HEADING));
  const y = h1.y + h1.height / 2;
  const left = h1.x + 20;
  const right = h1.x + Math.min(220, h1.width - 20);
  return [
    { x: left, y: y - 8 },
    { x: right, y: y - 8 },
    { x: right, y: y + 8 },
    { x: left, y: y + 8 },
  ];
}

/** True when `selector` (a stored Anchor selector) resolves to the element matching `css`. */
function resolvesTo(page: Page, selector: string | undefined, css: string): Promise<boolean> {
  return page.evaluate(
    ({ selector, css }) =>
      selector !== "" && document.querySelector(selector) === document.querySelector(css),
    { selector: selector ?? "", css },
  );
}

/** Fills the Composer, submits with a click and returns the created Feedback. */
async function submitComposer(page: Page, projectId: string, title: string) {
  const composer = composerDialog(page);
  await expect(composer).toBeVisible();
  await composer
    .getByLabel("Feedback", { exact: true })
    .fill(`${title}\nCreated by the annotation-tools conflict acceptance test.`);
  // Priority is required and never None (feedback-improvements Req 5.6).
  await composer.getByLabel("Priority").selectOption("Medium");
  const created = waitForFeedbackPost(page, projectId);
  await composer.getByRole("button", { name: "Add feedback" }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  await expect(composer).toBeHidden();
  return (await response.json()) as FeedbackBody;
}

const waitForFeedbackPost = (page: Page, projectId: string) =>
  page.waitForResponse(
    (r) =>
      r.request().method() === "POST" && r.url().endsWith(`/api/projects/${projectId}/feedback`),
  );

const waitForFeedbackPatch = (page: Page, projectId: string, feedbackId: string) =>
  page.waitForResponse(
    (r) =>
      r.request().method() === "PATCH" &&
      r.url().endsWith(`/api/projects/${projectId}/feedback/${feedbackId}`),
  );

/** The drawn Arrow's box spans its start and end points, give or take the shaft and head. */
function expectArrowDrawn(drawn: Box, start: Point, end: Point): void {
  const expected: Box = {
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    width: Math.abs(end.x - start.x),
    height: Math.abs(end.y - start.y),
  };
  expect(boxDistance(drawn, expected)).toBeLessThanOrEqual(ARROW_TOLERANCE_PX);
}

/** Fails on serious or critical axe violations; reports the others as annotations. */
async function scan(page: Page, label: string, testInfo: TestInfo): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).analyze();
  const blocking = violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  for (const v of violations.filter((v) => !blocking.includes(v))) {
    testInfo.annotations.push({
      type: "axe",
      description: `${label}: ${v.id} (${v.impact ?? "unknown"}) on ${v.nodes.length} node(s)`,
    });
  }
  const summary = blocking.map((v) => ({
    id: v.id,
    impact: v.impact,
    targets: v.nodes.map((n) => n.target.join(" ")),
  }));
  expect(summary, `${label}: serious or critical axe violations`).toEqual([]);
}

/** The focused element, looking through open shadow roots. */
type Focused = {
  label: string;
  className: string;
  outlineWidth: string;
  outlineStyle: string;
};

function focused(page: Page): Promise<Focused | null> {
  return page.evaluate(() => {
    let el: Element | null = document.activeElement;
    while (el?.shadowRoot) {
      const inner = el.shadowRoot.activeElement;
      if (inner === null) break;
      el = inner;
    }
    if (el === null || el === document.body) return null;
    const style = getComputedStyle(el);
    return {
      label: (el.getAttribute("aria-label") ?? el.textContent ?? "").trim(),
      className: el.getAttribute("class") ?? "",
      outlineWidth: style.outlineWidth,
      outlineStyle: style.outlineStyle,
    };
  });
}

/** Presses Tab (or Shift+Tab) until `match` holds for the focused element; returns it. */
async function tabTo(
  page: Page,
  match: (f: Focused) => boolean,
  description: string,
  { backwards = false, max = 40 } = {},
): Promise<Focused> {
  for (let i = 0; i < max; i++) {
    await page.keyboard.press(backwards ? "Shift+Tab" : "Tab");
    const f = await focused(page);
    if (f !== null && match(f)) return f;
  }
  throw new Error(`Tab did not reach ${description} in ${max} presses.`);
}

const byLabel = (label: string) => (f: Focused) => f.label === label;

async function press(page: Page, key: string, times: number): Promise<void> {
  for (let i = 0; i < times; i++) await page.keyboard.press(key);
}

/** Moves the keyboard rectangle or point by whole key steps towards `dx`, `dy` px. */
async function stepBy(page: Page, dx: number, dy: number, modifier = ""): Promise<void> {
  const prefix = modifier === "" ? "" : `${modifier}+`;
  const nx = Math.round(dx / KEY_STEP_PX);
  const ny = Math.round(dy / KEY_STEP_PX);
  await press(page, `${prefix}${nx < 0 ? "ArrowLeft" : "ArrowRight"}`, Math.abs(nx));
  await press(page, `${prefix}${ny < 0 ? "ArrowUp" : "ArrowDown"}`, Math.abs(ny));
}

/** Reads `translate(Xpx, Ypx)` and the size of a keyboard Markup mark. */
function markBox(page: Page, selector: string): Promise<Box> {
  return pinpointRoot(page)
    .locator(selector)
    .evaluate((node: HTMLElement) => {
      const m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(node.style.transform);
      return {
        x: Number(m?.[1] ?? NaN),
        y: Number(m?.[2] ?? NaN),
        width: parseFloat(node.style.width) || 0,
        height: parseFloat(node.style.height) || 0,
      };
    });
}

const keyboardRect = (page: Page) => markBox(page, `.${KEYBOARD_RECT_CLASS}`);
const keyboardPoint = async (page: Page): Promise<Point> => {
  const { x, y } = await markBox(page, `.${KEYBOARD_POINT_CLASS}[data-point="current"]`);
  return { x, y };
};

/** The polite live region text of the tool bar (Req 13.3). */
const liveText = (page: Page, text: RegExp) => pinpointRoot(page).getByText(text);

test("two reviewers edit the same Area_Feedback and the second keeps their Markup after a conflict", async ({
  owner,
  addMember,
  createDemoProject,
  signedInContext,
  prepareDemo,
}, testInfo) => {
  test.setTimeout(120_000);
  const project = await createDemoProject(owner);
  const member = await addMember(owner, project.id, "Member");
  const contextA = await signedInContext(owner);
  const contextB = await signedInContext(member);
  await prepareDemo(contextA, owner, project.id);
  await prepareDemo(contextB, member, project.id);
  const a = await contextA.newPage();
  const b = await contextB.newPage();
  for (const page of [a, b]) await page.setViewportSize({ width: 1280, height: 720 });

  // Reviewer A creates Area_Feedback with a painted region and no Arrow.
  await a.goto(e2eUrls.demoUrl);
  await startReview(a);
  await toolButton(a, "Lasso").click();
  await drawLasso(a, await headingLasso(a));
  await toolButton(a, "Done").click();
  const title = `Conflict flow ${shortId()}`;
  const created = await submitComposer(a, project.id, title);
  expect(parseArea(created.area).arrows).toHaveLength(0);
  expect(created.markupVersion).toBe(1);

  // Both reviewers open the same Feedback and choose "Edit markup" (Req 17.1, 17.2).
  await a.reload();
  await b.goto(e2eUrls.demoUrl);
  for (const page of [a, b]) {
    await startReview(page);
    const pin = pinFor(page, "1", title);
    await expect(pin).toBeVisible();
    await pin.click();
    const panel = feedbackPanel(page);
    await expect(panel.getByRole("heading", { name: title })).toBeVisible();
    await panel.getByRole("button", { name: "Edit markup", exact: true }).click();
    await expect(annotationTools(page).getByRole("button", { name: "Save markup" })).toBeVisible();
    await toolButton(page, "Draw arrow").click();
  }

  // A adds an Arrow at the CTA and saves first: version 2.
  const ctaA = await rect(a.locator(CTA));
  const arrowA = {
    from: { x: ctaA.x + ctaA.width + 140, y: centerOf(ctaA).y },
    to: centerOf(ctaA),
  };
  await drawArrow(a, arrowA.from, arrowA.to);
  const savedA = waitForFeedbackPatch(a, project.id, created.id);
  await annotationTools(a).getByRole("button", { name: "Save markup" }).click();
  const responseA = await savedA;
  expect(responseA.status()).toBe(200);
  expect(((await responseA.json()) as FeedbackBody).markupVersion).toBe(2);

  // B adds a different Arrow above the CTA and saves with the stale version: 409 and the
  // ConflictDialog with the other reviewer's Markup drawn as a ghost (Req 20.7, 20.9).
  const ctaB = await rect(b.locator(CTA));
  const arrowB = {
    from: { x: ctaB.x + ctaB.width + 200, y: centerOf(ctaB).y - 50 },
    to: { x: ctaB.x + ctaB.width + 40, y: centerOf(ctaB).y - 50 },
  };
  const heroB = await rect(b.locator(HERO));
  await drawArrow(b, arrowB.from, arrowB.to);
  const saveB = annotationTools(b).getByRole("button", { name: "Save markup" });
  const conflicted = waitForFeedbackPatch(b, project.id, created.id);
  await saveB.click();
  const conflict = await conflicted;
  expect(conflict.status()).toBe(409);
  expect(conflict.request().postDataJSON()).toMatchObject({ expectedMarkupVersion: 1 });
  const dialog = pinpointRoot(b).getByRole("alertdialog", { name: CONFLICT_HEADING });
  await expect(dialog).toBeVisible();
  await expect(dialog).toBeFocused();
  await expect(pinpointRoot(b).locator(`.${CONFLICT_GHOST_CLASS}:not([hidden])`)).toHaveCount(1);
  await expect(liveText(b, /^Someone else changed this markup\. Choose/)).toHaveCount(1);
  await scan(b, "ConflictDialog", testInfo);

  // Escape keeps the dialog (Req 20.12); Tab reaches "Keep mine" inside it; Enter chooses it.
  await b.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  const keepMine = dialog.getByRole("button", { name: "Keep mine" });
  await tabTo(b, byLabel("Keep mine"), '"Keep mine"', { max: 4 });
  await expect(keepMine).toBeFocused();
  expect((await focused(b))?.outlineWidth).toBe(FOCUS_RING_WIDTH);
  const resent = waitForFeedbackPatch(b, project.id, created.id);
  await b.keyboard.press("Enter");
  const response = await resent;
  expect(response.status()).toBe(200);
  // "Keep mine" resends the draft with the version from the 409 response (Req 20.10).
  expect(response.request().postDataJSON()).toMatchObject({ expectedMarkupVersion: 2 });
  const kept = (await response.json()) as FeedbackBody;
  expect(kept.markupVersion).toBe(3);
  await expect(dialog).toBeHidden();
  await expect(saveB).toBeHidden();

  // The stored Markup is B's: the painted shape and B's Arrow only.
  const area = parseArea(kept.area);
  expect(area.shape.length).toBeGreaterThan(0);
  expect(area.arrows).toHaveLength(1);
  const [x1, y1, x2, y2] = area.arrows[0]!;
  expect(pointDistance(mapPoint(heroB, x1, y1), arrowB.from)).toBeLessThanOrEqual(2);
  expect(pointDistance(mapPoint(heroB, x2, y2), arrowB.to)).toBeLessThanOrEqual(2);
  const stored = await owner.api.getFeedback(project.id, created.id);
  expect(stored).toMatchObject({ id: created.id, markupVersion: 3 });
  expect(stored.area).toEqual(kept.area);

  // Req 20.13: after a reload both reviewers see B's Arrow on the same thread.
  const options = { feedbackId: created.id, refSelector: HERO, pin: "1" };
  for (const page of [a, b]) {
    await page.reload();
    await expect(pinFor(page, "1", title)).toBeVisible();
    await expect.poll(async () => (await measureMarkup(page, options)).arrows !== null).toBe(true);
    const drawn = await measureMarkup(page, options);
    expectArrowDrawn(drawn.arrows!, mapPoint(drawn.ref, x1, y1), mapPoint(drawn.ref, x2, y2));
  }
  expect((await owner.api.listFeedback(project.id)).map((f) => f.id)).toEqual([created.id]);
});

test("keyboard-only area and Arrow Markup, with axe scans of the tool bar and the Composer", async ({
  page,
  owner,
  createDemoProject,
  prepareDemo,
}, testInfo) => {
  test.setTimeout(120_000);
  const project = await createDemoProject(owner);
  await prepareDemo(page, owner, project.id);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(e2eUrls.demoUrl);
  const launcher = launcherButton(page);
  await expect(launcher).toHaveText("Start review");

  // Tab to the launcher and turn Review_Mode on with Enter.
  await tabTo(page, (f) => f.label.includes("Start review"), "the launcher");
  await page.keyboard.press("Enter");
  await expect(launcher).toHaveText("Stop review");
  await expect(annotationTools(page)).toBeVisible();

  // Req 1.5: tool buttons are reached with Tab, show the focus ring and work with Enter.
  const paintArea = await tabTo(page, byLabel("Lasso"), '"Lasso"');
  expect(paintArea.outlineWidth).toBe(FOCUS_RING_WIDTH);
  expect(paintArea.outlineStyle).not.toBe("none");
  // Tab passed the page's links and form on the way, which scrolled the page; the tool bar is
  // fixed, so scrolling back keeps the focus. The Markup goes on the hero.
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await page.keyboard.press("Enter");
  await expect(toolButton(page, "Lasso")).toHaveAttribute("aria-pressed", "true");
  await expect(toolButton(page, "Select element")).toHaveAttribute("aria-pressed", "false");

  // Req 13.1: the keyboard surface shows a rectangle; Shift+arrows resize it, arrows move it,
  // Enter adds it.
  await tabTo(page, (f) => f.className.includes(KEYBOARD_MARKUP_CLASS), "keyboard Markup", {
    backwards: true,
  });
  await expect(pinpointRoot(page).locator(`.${KEYBOARD_RECT_CLASS}`)).toBeVisible();
  await stepBy(page, -40, -56, "Shift");
  const h1 = await rect(page.locator(HERO_HEADING));
  const start = await keyboardRect(page);
  expect({ width: start.width, height: start.height }).toEqual({ width: 120, height: 40 });
  await stepBy(page, h1.x + 24 - start.x, h1.y + 8 - start.y);
  const painted = await keyboardRect(page);
  expect(Math.abs(painted.x - (h1.x + 24))).toBeLessThanOrEqual(KEY_STEP_PX / 2);
  expect(Math.abs(painted.y - (h1.y + 8))).toBeLessThanOrEqual(KEY_STEP_PX / 2);
  await scan(page, "Tool bar with keyboard Markup", testInfo);
  await page.keyboard.press("Enter");
  await expect(liveText(page, /^Rectangle added, .* 1 lasso, 0 arrows\./)).toHaveCount(1);

  // Req 13.2: switch to the Arrow_Tool with the keyboard, place the start point, Enter, place
  // the end point on the CTA, Enter.
  // Enter on a tool bar button works while the PaintSurface is mounted.
  await tabTo(page, byLabel("Draw arrow"), '"Draw arrow"');
  await page.keyboard.press("Enter");
  await expect(toolButton(page, "Draw arrow")).toHaveAttribute("aria-pressed", "true");
  await tabTo(page, (f) => f.className.includes(KEYBOARD_MARKUP_CLASS), "keyboard Markup", {
    backwards: true,
  });
  const cta = await rect(page.locator(CTA));
  const ctaCenter = centerOf(cta);
  const first = await keyboardPoint(page);
  await stepBy(page, cta.x + cta.width + 120 - first.x, ctaCenter.y - first.y);
  const arrowStart = await keyboardPoint(page);
  await page.keyboard.press("Enter");
  await expect(liveText(page, /^Arrow start set at /)).toHaveCount(1);
  const end = await keyboardPoint(page);
  await stepBy(page, ctaCenter.x - end.x, 0);
  const arrowEnd = await keyboardPoint(page);
  expect(arrowEnd.x).toBeGreaterThanOrEqual(cta.x);
  expect(arrowEnd.x).toBeLessThanOrEqual(cta.x + cta.width);
  await page.keyboard.press("Enter");
  await expect(liveText(page, /^Arrow 1 added\. 1 lasso, 1 arrow\./)).toHaveCount(1);
  await expect(
    annotationTools(page).getByRole("button", { name: "Arrow 1", exact: true }),
  ).toBeVisible();

  // Done opens the Composer with focus in its text field; axe checks the Composer over the
  // Markup, then the reviewer types and submits with the keyboard.
  const hero = await rect(page.locator(HERO));
  await tabTo(page, byLabel("Done"), '"Done"');
  await page.keyboard.press("Enter");
  const composer = composerDialog(page);
  await expect(composer).toBeVisible();
  await expect(composer.getByLabel("Feedback", { exact: true })).toBeFocused();
  await scan(page, "Composer with Markup", testInfo);
  const title = `Keyboard flow ${shortId()}`;
  await page.keyboard.type(`${title}\nCreated with the keyboard only.`);
  // Priority is required and never None (feedback-improvements Req 5.6). Its options are its text.
  await tabTo(page, (f) => f.label.includes("Urgent"), "the Priority select", { max: 5 });
  await page.keyboard.press("ArrowDown");
  await expect(composer.getByLabel("Priority")).toHaveValue("Low");
  const posted = waitForFeedbackPost(page, project.id);
  await tabTo(page, byLabel("Add feedback"), '"Add feedback"', { max: 10 });
  await page.keyboard.press("Enter");
  const response = await posted;
  expect(response.status()).toBe(201);
  await expect(composer).toBeHidden();
  const created = (await response.json()) as FeedbackBody;

  // The Area holds the keyboard rectangle and the keyboard Arrow, relative to the hero.
  expect(await resolvesTo(page, created.anchor?.selector, HERO)).toBe(true);
  const area = parseArea(created.area);
  const [bx, by, bw, bh] = area.box;
  const stored: Box = {
    x: hero.x + bx! * hero.width,
    y: hero.y + by! * hero.height,
    width: bw! * hero.width,
    height: bh! * hero.height,
  };
  // The box covers the rectangle and the Arrow; its left part is the rectangle.
  expect(Math.abs(stored.x - painted.x)).toBeLessThanOrEqual(SHAPE_TOLERANCE_PX);
  expect(Math.abs(stored.y - painted.y)).toBeLessThanOrEqual(SHAPE_TOLERANCE_PX);
  expect(area.arrows).toHaveLength(1);
  const [x1, y1, x2, y2] = area.arrows[0]!;
  expect(pointDistance(mapPoint(hero, x1, y1), arrowStart)).toBeLessThanOrEqual(2);
  expect(pointDistance(mapPoint(hero, x2, y2), arrowEnd)).toBeLessThanOrEqual(2);
  await expect(pinFor(page, "1", title)).toBeVisible();
});

/**
 * Reads the window and document listeners through the DevTools protocol, as
 * `target:type:capture:script` strings. Only listeners added by page scripts (scripts with a
 * URL, such as widget.js) count: Playwright's injected scripts have no URL and keep their own
 * window capture listeners after locator clicks.
 */
async function pageListeners(page: Page): Promise<{ read: () => Promise<string[]> }> {
  const cdp: CDPSession = await page.context().newCDPSession(page);
  const urls = new Map<string, string>();
  cdp.on("Debugger.scriptParsed", (e) => urls.set(e.scriptId, e.url));
  // Enabling the debugger reports every script parsed so far.
  await cdp.send("Debugger.enable");
  return {
    async read() {
      const all: string[] = [];
      for (const target of ["window", "document"]) {
        const { result } = await cdp.send("Runtime.evaluate", { expression: target });
        const { listeners } = await cdp.send("DOMDebugger.getEventListeners", {
          objectId: result.objectId!,
        });
        for (const l of listeners) {
          const url = urls.get(l.scriptId) ?? "";
          if (url !== "") {
            all.push(`${target}:${l.type}:${l.useCapture}:${new URL(url).pathname}`);
          }
        }
        await cdp.send("Runtime.releaseObject", { objectId: result.objectId! });
      }
      return all.sort();
    },
  };
}

/** Painting UI left in the Pinpoint_UI_Root. */
function paintingUi(page: Page): Promise<string[]> {
  return page.evaluate(
    (classes) => {
      const root = document.querySelector("pinpoint-root")?.shadowRoot;
      if (!root) throw new Error("The Pinpoint_UI_Root is missing or closed.");
      return classes.flatMap((c) => [...root.querySelectorAll(`.${c}`)].map(() => c));
    },
    [PAINT_SURFACE_CLASS, PAINT_LAYER_CLASS, KEYBOARD_MARKUP_CLASS],
  );
}

test("Review_Mode off after drawing a Lasso leaves host links, forms and handlers working", async ({
  page,
  owner,
  createDemoProject,
  prepareDemo,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "Listener counts use the Chromium DevTools protocol.");
  const project = await createDemoProject(owner);
  await prepareDemo(page, owner, project.id);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(e2eUrls.demoUrl);
  await expect(launcherButton(page)).toHaveText("Start review");
  await expect(feedbackPanel(page).getByRole("button", { name: /^Feedback/ })).toBeVisible();
  const listeners = await pageListeners(page);
  const before = await listeners.read();
  // The Widget's own listeners, such as the launcher's, are in the baseline.
  expect(before.some((l) => l.includes("/widget.js"))).toBe(true);
  expect(await paintingUi(page)).toEqual([]);

  // Draw a Lasso and an Arrow, so the PaintSurface and Paint_Layer are in use.
  await startReview(page);
  await toolButton(page, "Lasso").click();
  await drawLasso(page, await headingLasso(page));
  await toolButton(page, "Draw arrow").click();
  const cta = await rect(page.locator(CTA));
  await drawArrow(page, { x: cta.x + cta.width + 140, y: centerOf(cta).y }, centerOf(cta));
  expect(await paintingUi(page)).toEqual(
    expect.arrayContaining([PAINT_SURFACE_CLASS, PAINT_LAYER_CLASS]),
  );
  // Review_Mode's capture listeners are visible to the check.
  expect((await listeners.read()).length).toBeGreaterThan(before.length);

  // Req 1.7, 12.2: Review_Mode off removes the painting UI and every listener it added.
  await launcherButton(page).click();
  await expect(launcherButton(page)).toHaveText("Start review");
  await expect(annotationTools(page)).toBeHidden();
  expect(await paintingUi(page)).toEqual([]);
  expect(await listeners.read()).toEqual(before);

  // Host pointer handlers see a drag over the heading, and nothing is painted or selected.
  await page.evaluate((selector) => {
    const w = window as unknown as { __hostEvents: string[] };
    w.__hostEvents = [];
    const h1 = document.querySelector(selector)!;
    for (const type of ["pointerdown", "pointermove", "pointerup", "click"]) {
      h1.addEventListener(type, () => w.__hostEvents.push(type));
    }
  }, HERO_HEADING);
  await drawLasso(page, await headingLasso(page));
  const events = await page.evaluate(
    () => (window as unknown as { __hostEvents: string[] }).__hostEvents,
  );
  expect(events).toEqual(expect.arrayContaining(["pointerdown", "pointermove", "pointerup"]));
  expect(await paintingUi(page)).toEqual([]);
  await expect(composerDialog(page)).toBeHidden();

  // The form's submit handler runs.
  await page.getByLabel("Your name").fill("Kim");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByText("Thanks, Kim. Your message was received.")).toBeVisible();

  // The CTA's click handler runs and the link navigates.
  await page.locator(CTA).click();
  await page.waitForURL(/\/about\.html$/);
  expect(
    await page.evaluate(() => sessionStorage.getItem("pinpoint-demo:hero-cta-clicked")),
  ).not.toBeNull();
});

// Tagged @perf: it runs alone in the chromium-perf project (`pnpm test:e2e:perf`), because
// other workers on the same machine add long tasks of their own.
test(
  "50 Lassos under 4x CPU throttling cause no long task over 50 ms",
  { tag: "@perf" },
  async ({ page, owner, createDemoProject, prepareDemo, browserName }, testInfo) => {
    test.skip(browserName !== "chromium", "CPU throttling uses the Chromium DevTools protocol.");
    test.setTimeout(240_000);
    const project = await createDemoProject(owner);
    await prepareDemo(page, owner, project.id);
    await page.setViewportSize({ width: 1280, height: 720 });
    const cdp = await page.context().newCDPSession(page);

    // Other workers of the suite share the machine's CPU, and a throttled page is sensitive to
    // that. A slow painting path shows long tasks on every attempt; a busy machine rarely twice
    // in a row. So a second attempt on a fresh page runs only when the first saw a long task, and
    // the first attempt's long tasks are reported as an annotation.
    let longTasks: LongTask[] = [];
    for (let attempt = 1; attempt <= PERF_ATTEMPTS; attempt++) {
      longTasks = await paintUnderThrottle(page, cdp);
      if (longTasks.length === 0) break;
      testInfo.annotations.push({
        type: "long tasks",
        description: `Attempt ${attempt}: ${longTasks.map((t) => `${Math.round(t.duration)} ms`).join(", ")}`,
      });
    }
    expect(longTasks).toEqual([]);
  },
);

type LongTask = { start: number; duration: number };

/**
 * Loads the Demo_Site, turns Review_Mode on with the Area_Tool, paints 50 Lassos under 4x CPU
 * throttling and returns the long tasks over 50 ms seen while painting.
 */
async function paintUnderThrottle(page: Page, cdp: CDPSession): Promise<LongTask[]> {
  await page.goto(e2eUrls.demoUrl);
  await startReview(page);
  await toolButton(page, "Lasso").click();
  await expect(toolButton(page, "Lasso")).toHaveAttribute("aria-pressed", "true");

  // Lassos go between the sticky header and the tool bar, in a 5 by 10 grid.
  const header = await rect(page.locator('[data-review-id="site-header"]'));
  const toolbar = await rect(annotationTools(page));
  const top = header.y + header.height + 30;
  const bottom = toolbar.y - 30;
  const rowHeight = (bottom - top) / 10;
  const lassos: Point[][] = [];
  for (let row = 0; row < 10; row++) {
    for (let col = 0; col < 5; col++) {
      const x = 80 + col * 230;
      const y = top + row * rowHeight + rowHeight / 2;
      lassos.push([
        { x, y: y - 6 },
        { x: x + 90, y: y + 6 },
        { x: x + 180, y: y - 6 },
      ]);
    }
  }
  expect(lassos).toHaveLength(LASSO_COUNT);

  await page.evaluate(() => {
    const w = window as unknown as { __longTasks: { start: number; duration: number }[] };
    w.__longTasks = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        w.__longTasks.push({ start: e.startTime, duration: e.duration });
      }
    }).observe({ type: "longtask" });
  });
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  try {
    for (const lasso of lassos) await drawLasso(page, lasso);
    // Let the last frames and any deferred work run while still throttled.
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 200))),
        ),
    );
  } finally {
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  }

  await expect(liveText(page, /^Lasso added\. 50 lassos\./)).toHaveCount(1);
  const longTasks = await page.evaluate(
    () => (window as unknown as { __longTasks: LongTask[] }).__longTasks,
  );
  return longTasks.filter((t) => t.duration > LONG_TASK_MS);
}
