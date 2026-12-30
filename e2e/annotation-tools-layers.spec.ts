// Fixed elements and broad anchors (annotation-tools Req 18.3, 18.9, 19.11): Markup drawn on the
// sticky Demo_Site header stays on the header when the page scrolls, Markup that crosses the
// header and the page flow is refused, and Markup drawn across the `features` and `contact`
// sections follows its first Content_Anchor after the sections swap places and the page reloads.
//
// Lassos are real mouse gestures over the Widget's PaintSurface (Playwright mouse input produces
// pointer events with `pointerType: "mouse"`). The Widget renders into closed shadow roots;
// `prepareDemo` opens them for this test only.
//
// Section swap. The Demo_Site's `?order=reversed` swaps the sections, but a query parameter gives
// a different Canonical_URL, so Feedback created on `/` would not load there. The reorder test
// therefore stays on `/` and swaps the sections with an init script that does what
// `reverseSections` in apps/demo/src/page.ts does, at the same point (before the deferred page
// scripts and the Widget run).
import { randomUUID } from "node:crypto";
import { parseAreaValue, type AreaV1, type FeedbackDTO } from "@pinpoint/shared";
import type { Locator, Page } from "@playwright/test";
import { e2eUrls } from "../playwright.config";
import { expect, test } from "./support/fixtures";

const HEADER = 'header[data-review-id="site-header"]';
/** `DONE_MESSAGES.mixed_layers` in packages/annotation/src/tools/area-done.ts. */
const MIXED_LAYERS_MESSAGE =
  "This markup crosses fixed and scrolling content. Use the Group_Tool to mark them separately.";
/** `BROAD_AREA_NOTICE` in packages/annotation/src/tools/area-done.ts. */
const BROAD_AREA_NOTICE = "This area is large. For separate parts, try the Group_Tool.";
/** Class names from packages/annotation/src/styles.ts. */
const NOTICE_CLASS = "pp-notice";
const AREA_HIGHLIGHT_CLASS = "pp-area";
const AREA_SHAPE_CLASS = "pp-area-shape";
/** Allowed placement difference, in CSS px (rounding of the stored 4-decimal fractions). */
const TOLERANCE_PX = 2;

type Box = { x: number; y: number; width: number; height: number };
type Point = readonly [x: number, y: number];

const ui = (page: Page) => page.locator("pinpoint-root");
const launcherButton = (page: Page) => page.locator("pinpoint-launcher").getByRole("button");
const toolbar = (page: Page) => ui(page).getByRole("group", { name: "Annotation tools" });
const composerDialog = (page: Page) => ui(page).getByRole("dialog", { name: "New feedback" });
const notice = (page: Page) => ui(page).locator(`.${NOTICE_CLASS}`);
const areaShape = (page: Page, feedbackId: string) =>
  ui(page).locator(
    `g.${AREA_HIGHLIGHT_CLASS}[data-feedback-id="${feedbackId}"] .${AREA_SHAPE_CLASS}`,
  );

/** The viewport box of `locator` from `getBoundingClientRect`, which also works for SVG paths. */
async function boxOf(locator: Locator): Promise<Box> {
  return locator.evaluate((node) => {
    const r = node.getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height };
  });
}

const offset = (inner: Box, outer: Box) => ({ dx: inner.x - outer.x, dy: inner.y - outer.y });

/** True when `inner` lies inside `outer`, within the tolerance. */
const inside = (inner: Box, outer: Box) =>
  inner.x >= outer.x - TOLERANCE_PX &&
  inner.y >= outer.y - TOLERANCE_PX &&
  inner.x + inner.width <= outer.x + outer.width + TOLERANCE_PX &&
  inner.y + inner.height <= outer.y + outer.height + TOLERANCE_PX;

async function startReviewWithAreaTool(page: Page): Promise<void> {
  const launcher = launcherButton(page);
  await expect(launcher).toHaveText("Start review");
  await launcher.click();
  await expect(launcher).toHaveText("Stop review");
  const lasso = toolbar(page).getByRole("button", { name: "Lasso", exact: true });
  await lasso.click();
  await expect(lasso).toHaveAttribute("aria-pressed", "true");
}

/** One Lasso through `points` with the primary mouse button, in small steps. The Widget closes the path. */
async function drawLasso(page: Page, points: readonly Point[]): Promise<void> {
  const [first, ...rest] = points;
  if (first === undefined) throw new Error("A Lasso needs at least one point.");
  await page.mouse.move(first[0], first[1]);
  await page.mouse.down();
  for (const [x, y] of rest) await page.mouse.move(x, y, { steps: 12 });
  await page.mouse.up();
}

/** Fills the open Composer, submits it and returns the created Feedback. */
async function submitComposer(page: Page, projectId: string, title: string): Promise<FeedbackDTO> {
  const composer = composerDialog(page);
  await expect(composer).toBeVisible();
  await composer
    .getByLabel("Feedback", { exact: true })
    .fill(`${title}\nCreated by the annotation-tools layers acceptance test.`);
  // Priority is required and never None (feedback-improvements Req 5.6).
  await composer.getByLabel("Priority").selectOption("Medium");
  const created = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" && r.url().endsWith(`/api/projects/${projectId}/feedback`),
  );
  await composer.getByRole("button", { name: "Add feedback" }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  await expect(composer).toBeHidden();
  return (await response.json()) as FeedbackDTO;
}

function storedArea(feedback: FeedbackDTO): AreaV1 {
  const parsed = parseAreaValue(feedback.area);
  if (!parsed.ok) throw new Error(`The Feedback has no valid Area: ${parsed.error.reason}.`);
  return parsed.value;
}

function anchorSelector(anchor: unknown): string {
  const selector = (anchor as { selector?: unknown } | null)?.selector;
  if (typeof selector !== "string" || selector === "")
    throw new Error("The Anchor has no selector.");
  return selector;
}

test("an area drawn on the sticky header stays on the header when the page scrolls", async ({
  page,
  owner,
  createDemoProject,
  prepareDemo,
}) => {
  const project = await createDemoProject(owner);
  await prepareDemo(page, owner, project.id);
  // Short, so the page scrolls well past the header's height.
  await page.setViewportSize({ width: 1280, height: 480 });
  await page.goto(e2eUrls.demoUrl);
  await startReviewWithAreaTool(page);

  // A rectangle in the empty part of the nav bar, well inside the header.
  const header = page.locator(HEADER);
  const h = await boxOf(header);
  const y = h.y + h.height / 2;
  const left = h.x + h.width * 0.3;
  const right = h.x + h.width * 0.55;
  await drawLasso(page, [
    [left, y - 10],
    [right, y - 10],
    [right, y + 10],
    [left, y + 10],
  ]);
  await toolbar(page).getByRole("button", { name: "Done", exact: true }).click();

  const title = `Sticky header ${randomUUID().slice(0, 8)}`;
  const feedback = await submitComposer(page, project.id, title);
  storedArea(feedback);
  // Req 18.2: the Reference element is the header or inside it, not page flow content under it.
  const selector = anchorSelector(feedback.anchor);
  expect(
    await page.evaluate(
      ({ selector, header }) => document.querySelector(selector)?.closest(header) != null,
      { selector, header: HEADER },
    ),
  ).toBe(true);

  // After a reload the stored highlight is drawn on the header.
  await page.reload();
  const shape = areaShape(page, feedback.id);
  await expect(shape).toBeVisible();
  await expect.poll(async () => inside(await boxOf(shape), await boxOf(header))).toBe(true);
  const before = offset(await boxOf(shape), await boxOf(header));
  const heroBefore = await boxOf(page.locator("section.hero"));

  // Scroll: the page content moves, the sticky header and its highlight do not.
  await page.evaluate(() => window.scrollBy({ top: 300, behavior: "instant" }));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(200);
  const heroAfter = await boxOf(page.locator("section.hero"));
  expect(heroBefore.y - heroAfter.y).toBeGreaterThan(200);
  expect((await boxOf(header)).y).toBeCloseTo(0, 0);
  await expect
    .poll(async () => {
      const now = offset(await boxOf(shape), await boxOf(header));
      return Math.max(Math.abs(now.dx - before.dx), Math.abs(now.dy - before.dy));
    })
    .toBeLessThanOrEqual(TOLERANCE_PX);
  expect(inside(await boxOf(shape), await boxOf(header))).toBe(true);
  await expect(shape).toBeVisible();
});

test("Markup that crosses the sticky header and the page flow is refused", async ({
  page,
  owner,
  createDemoProject,
  prepareDemo,
}) => {
  const project = await createDemoProject(owner);
  await prepareDemo(page, owner, project.id);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(e2eUrls.demoUrl);
  await startReviewWithAreaTool(page);

  const posts: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/feedback")) {
      posts.push(request.url());
    }
  });

  // One rectangle from the header down into the hero section.
  const h = await boxOf(page.locator(HEADER));
  const hero = await boxOf(page.locator("section.hero"));
  const x = hero.x + hero.width * 0.6;
  const top = h.y + h.height / 2;
  const bottom = hero.y + 60;
  await drawLasso(page, [
    [x - 30, top],
    [x + 30, top],
    [x + 30, bottom],
    [x - 30, bottom],
  ]);
  const undo = toolbar(page).getByRole("button", { name: "Undo", exact: true });
  await expect(undo).toBeEnabled();
  await toolbar(page).getByRole("button", { name: "Done", exact: true }).click();

  // Req 18.3: the message is shown, the Lasso is kept and no Composer opens.
  await expect(notice(page)).toHaveText(MIXED_LAYERS_MESSAGE);
  await expect(composerDialog(page)).toHaveCount(0);
  await expect(undo).toBeEnabled();
  await expect(launcherButton(page)).toHaveText("Stop review");
  expect(posts).toEqual([]);
});

test("an area across two sections follows its first Content_Anchor after the sections swap", async ({
  page,
  owner,
  createDemoProject,
  prepareDemo,
}) => {
  const project = await createDemoProject(owner);
  await prepareDemo(page, owner, project.id);
  // Tall, so the features and contact sections are both in view below the sticky header.
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.goto(e2eUrls.demoUrl);
  await startReviewWithAreaTool(page);

  // One rectangle from the middle of the first feature card into the contact section.
  const card = await boxOf(page.locator("section.features article.feature").first());
  const contact = await boxOf(page.locator("section.contact"));
  const header = await boxOf(page.locator(HEADER));
  expect(card.y).toBeGreaterThan(header.y + header.height);
  expect(contact.y + 40).toBeLessThan(1000);
  const x = card.x + card.width / 2;
  const top = card.y + card.height / 2;
  const bottom = contact.y + 40;
  await drawLasso(page, [
    [x - 30, top],
    [x + 30, top],
    [x + 30, bottom],
    [x - 30, bottom],
  ]);
  await toolbar(page).getByRole("button", { name: "Done", exact: true }).click();

  // Req 19.3: the Reference element is broad, so the notice shows and the Composer still opens.
  await expect(notice(page)).toHaveText(BROAD_AREA_NOTICE);
  const title = `Two sections ${randomUUID().slice(0, 8)}`;
  const feedback = await submitComposer(page, project.id, title);
  const area = storedArea(feedback);
  const first = area.contentAnchors?.[0];
  if (first === undefined) throw new Error("The broad Area has no Content_Anchors.");
  expect(
    await page.evaluate(
      (s) => document.querySelector(s)?.localName,
      anchorSelector(feedback.anchor),
    ),
  ).toBe("main");

  // Where the first Content_Anchor's element is, described so it can be found after the swap:
  // the class of its `main > section` and the child index path from that section.
  const path = await page.evaluate((selector) => {
    const node = document.querySelector(selector);
    const section = node?.closest("main > section");
    if (!node || !section) return null;
    const steps: number[] = [];
    for (let n: Element = node; n !== section; n = n.parentElement as Element) {
      steps.unshift(Array.prototype.indexOf.call(n.parentElement?.children ?? [], n));
    }
    return { section: section.classList[0] ?? "", steps };
  }, anchorSelector(first.anchor));
  if (path === null) throw new Error("The first Content_Anchor is not inside a section.");
  expect(["features", "contact"]).toContain(path.section);
  const target = (): Locator => {
    let locator = page.locator(`main > section.${path.section}`);
    for (const i of path.steps) locator = locator.locator(`:scope > :nth-child(${i + 1})`);
    return locator;
  };

  // Reload in the original order and record the highlight's offset from that element.
  await page.reload();
  const shape = areaShape(page, feedback.id);
  await expect(shape).toBeVisible();
  const before = offset(await boxOf(shape), await boxOf(target()));
  const targetBefore = await boxOf(target());

  // Swap the sections before the page scripts and the Widget run, then reload.
  await page.addInitScript(() => {
    document.addEventListener("readystatechange", () => {
      if (document.readyState !== "interactive") return;
      const features = document.querySelector("main > section.features");
      const contact = document.querySelector("main > section.contact");
      if (features && contact) features.before(contact);
    });
  });
  await page.reload();
  expect(
    await page.evaluate(() => {
      const sections = [...document.querySelectorAll("main > section")];
      return sections.map((s) => s.classList[0]);
    }),
  ).toEqual(["hero", "contact", "features"]);

  // The element moved further than the Moved threshold, so following `main` would be visibly off.
  const targetAfter = await boxOf(target());
  expect(Math.abs(targetAfter.y - targetBefore.y)).toBeGreaterThan(32);

  // Req 19.4: the highlight keeps its offset from the first Content_Anchor's element.
  await expect(shape).toBeVisible();
  await expect
    .poll(async () => {
      const now = offset(await boxOf(shape), await boxOf(target()));
      return Math.max(Math.abs(now.dx - before.dx), Math.abs(now.dy - before.dy));
    })
    .toBeLessThanOrEqual(TOLERANCE_PX);
});
