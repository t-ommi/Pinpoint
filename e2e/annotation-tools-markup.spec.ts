// annotation-tools acceptance scenarios for creating and editing Markup on the Demo_Site:
//
// - Draw a lasso area and draw an Arrow, submit, reload, and see the Area_Highlight and Pin in place,
//   also after a scroll and a viewport resize (Req 7.1, 7.2, 7.3, 14.4).
// - Group three elements, submit one Feedback item, reload, and see Pins 1.1 to 1.3 for one
//   thread (Req 16.17).
// - Edit the Markup of Area_Feedback to add an Arrow, reload, and see the new Markup, the same
//   thread and "Markup edited" (Req 17.14).
//
// Every test creates its own Project, so the Feedback it creates is the only Feedback on the
// page and gets Pin number 1 (fixtures.ts).
import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { e2eUrls } from "../playwright.config";
import { expect, test } from "./support/fixtures";
import {
  annotationTools,
  boxDistance,
  centerOf,
  composerDialog,
  contains,
  drawArrow,
  feedbackPanel,
  launcherButton,
  mapPoint,
  measureMarkup,
  drawLasso,
  parseArea,
  parseGroup,
  pinFor,
  pointDistance,
  rect,
  remapBox,
  lassoBox,
  toolButton,
  type Box,
  type Point,
} from "./support/markup";

const HERO = "section.hero";
const HERO_HEADING = "section.hero h1";
const CTA = 'a[data-review-id="hero-cta"]';
/** The three grouped elements, in selection order: heading, intro paragraph and CTA. */
const GROUP_ELEMENTS = [HERO_HEADING, "section.hero > p:first-of-type", CTA] as const;
/** `AREA_PIN_MARGIN_PX` in packages/annotation/src/pin-renderer.ts. */
const AREA_PIN_MARGIN_PX = 8;
/** Allowed gap between a drawn shape and the painted region: 4 px simplification plus rounding. */
const SHAPE_TOLERANCE_PX = 6;
/** Allowed gap between drawn Markup and its expected place after scroll or resize. */
const FOLLOW_TOLERANCE_PX = 3;
/** Allowed gap between an Arrow's drawn box and its end points (shaft and head widths). */
const ARROW_TOLERANCE_PX = 10;

const shortId = () => randomUUID().slice(0, 8);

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

/** An Arrow from the empty hero space right of the CTA to the CTA's center. */
async function arrowToCta(page: Page): Promise<{ from: Point; to: Point }> {
  const cta = await rect(page.locator(CTA));
  const to = centerOf(cta);
  return { from: { x: cta.x + cta.width + 140, y: to.y }, to };
}

/** Fills the Composer and submits; returns the created Feedback's JSON body. */
async function submitComposer(page: Page, projectId: string, title: string) {
  const composer = composerDialog(page);
  await expect(composer).toBeVisible();
  await composer
    .getByLabel("Feedback", { exact: true })
    .fill(`${title}\nCreated by the annotation-tools Markup acceptance test.`);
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
  return (await response.json()) as {
    id: string;
    anchor: { selector?: string } | null;
    area?: unknown;
    group?: unknown;
    markupVersion?: number;
  };
}

/** True when `selector` (a stored Anchor selector) resolves to the element matching `css`. */
function resolvesTo(page: Page, selector: string | undefined, css: string): Promise<boolean> {
  return page.evaluate(
    ({ selector, css }) =>
      selector !== "" && document.querySelector(selector) === document.querySelector(css),
    { selector: selector ?? "", css },
  );
}

/** The Area's box mapped onto the Reference box: its top-left is where the Pin sits (Req 7.2). */
const areaTopLeft = (area: { box: readonly number[] }, ref: Box): Point =>
  mapPoint(ref, area.box[0]!, area.box[1]!);

/**
 * Where the Pin of a partly visible Area sits: the top-left of its box, clamped per axis into the
 * viewport with an 8 px margin (Req 7.2).
 */
async function expectedAreaPin(
  page: Page,
  area: { box: readonly number[] },
  ref: Box,
): Promise<Point> {
  const { width, height } = page.viewportSize() ?? { width: 0, height: 0 };
  const p = areaTopLeft(area, ref);
  const clamp = (v: number, size: number) =>
    Math.min(Math.max(v, AREA_PIN_MARGIN_PX), size - AREA_PIN_MARGIN_PX);
  return { x: clamp(p.x, width), y: clamp(p.y, height) };
}

test("a lassoed area and an Arrow keep their Area_Highlight and Pin after reload, scroll and resize", async ({
  page,
  owner,
  createDemoProject,
  prepareDemo,
}) => {
  const project = await createDemoProject(owner);
  await prepareDemo(page, owner, project.id);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(e2eUrls.demoUrl);
  await startReview(page);

  // Lasso the heading, then draw an Arrow at the CTA: one Markup draft (Req 1.8).
  await toolButton(page, "Lasso").click();
  await expect(toolButton(page, "Lasso")).toHaveAttribute("aria-pressed", "true");
  const lasso = await headingLasso(page);
  await drawLasso(page, lasso);
  await toolButton(page, "Draw arrow").click();
  await expect(toolButton(page, "Draw arrow")).toHaveAttribute("aria-pressed", "true");
  const arrow = await arrowToCta(page);
  await drawArrow(page, arrow.from, arrow.to);
  await expect(
    annotationTools(page).getByRole("button", { name: "Arrow 1", exact: true }),
  ).toBeVisible();

  // The painted region and Arrow, relative to the hero at creation time.
  const heroAtCreation = await rect(page.locator(HERO));
  const painted = lassoBox(lasso);

  await toolButton(page, "Done").click();
  const title = `Area flow ${shortId()}`;
  const created = await submitComposer(page, project.id, title);

  // The Reference_Anchor is the hero section, the deepest element containing all Markup
  // (Req 4.1), and the Area holds the painted shape and one Arrow ending on the CTA.
  expect(await resolvesTo(page, created.anchor?.selector, HERO)).toBe(true);
  const area = parseArea(created.area);
  expect(area.shape.length).toBeGreaterThan(0);
  expect(area.arrows).toHaveLength(1);
  expect(area.contentAnchors ?? []).toHaveLength(0);
  const [x1, y1, x2, y2] = area.arrows[0]!;
  expect(pointDistance(mapPoint(heroAtCreation, x1, y1), arrow.from)).toBeLessThanOrEqual(2);
  expect(pointDistance(mapPoint(heroAtCreation, x2, y2), arrow.to)).toBeLessThanOrEqual(2);

  // Req 7.1, 7.2, 14.4: after a reload the Area_Highlight covers the painted region, the Arrow
  // ends on the CTA, and the Pin sits at the top-left of the Area box.
  await page.reload();
  const pin = pinFor(page, "1", title);
  await expect(pin).toBeVisible();
  const options = { feedbackId: created.id, refSelector: HERO, pin: "1" };
  await expect.poll(async () => (await measureMarkup(page, options)).shape !== null).toBe(true);
  const loaded = await measureMarkup(page, options);
  const expectedShape = remapBox(painted, heroAtCreation, loaded.ref);
  expect(boxDistance(loaded.shape!, expectedShape)).toBeLessThanOrEqual(SHAPE_TOLERANCE_PX);
  expect(loaded.arrows).not.toBeNull();
  const arrowStart = mapPoint(loaded.ref, x1, y1);
  const arrowEnd = mapPoint(loaded.ref, x2, y2);
  expect(contains(await rect(page.locator(CTA)), arrowEnd)).toBe(true);
  expectArrowDrawn(loaded.arrows!, arrowStart, arrowEnd);
  expect(pointDistance(loaded.pin!, areaTopLeft(area, loaded.ref))).toBeLessThanOrEqual(2);

  // Req 7.3: one scroll later the highlight and Pin moved with the hero, within one frame.
  const scrolled = await measureMarkup(page, { ...options, scrollBy: 150 });
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  expect(Math.abs(scrolled.ref.y - loaded.ref.y)).toBeGreaterThan(100);
  expect(
    boxDistance(scrolled.shape!, remapBox(loaded.shape!, loaded.ref, scrolled.ref)),
  ).toBeLessThanOrEqual(FOLLOW_TOLERANCE_PX);
  expectArrowDrawn(
    scrolled.arrows!,
    mapPoint(scrolled.ref, x1, y1),
    mapPoint(scrolled.ref, x2, y2),
  );
  // The scroll moves the top of the Area under the viewport edge; the Pin stays visible (Req 7.2).
  expect(
    pointDistance(scrolled.pin!, await expectedAreaPin(page, area, scrolled.ref)),
  ).toBeLessThanOrEqual(FOLLOW_TOLERANCE_PX);

  // Req 7.3, 8.4: after a resize the hero is narrower and the Area scales with it.
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await page.setViewportSize({ width: 760, height: 720 });
  await expect
    .poll(async () => {
      const m = await measureMarkup(page, options);
      if (m.shape === null || m.pin === null || m.ref.width >= loaded.ref.width - 100) return false;
      return (
        boxDistance(m.shape, remapBox(loaded.shape!, loaded.ref, m.ref)) <= FOLLOW_TOLERANCE_PX &&
        pointDistance(m.pin, await expectedAreaPin(page, area, m.ref)) <= FOLLOW_TOLERANCE_PX
      );
    })
    .toBe(true);
  const resized = await measureMarkup(page, options);
  expectArrowDrawn(resized.arrows!, mapPoint(resized.ref, x1, y1), mapPoint(resized.ref, x2, y2));
});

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

test("three grouped elements become one Feedback item with Pins 1.1 to 1.3 for one thread", async ({
  page,
  owner,
  createDemoProject,
  prepareDemo,
}) => {
  const project = await createDemoProject(owner);
  await prepareDemo(page, owner, project.id);
  // The Composer opens beside the Primary_Item. Wide, so it fits to the right of the heading,
  // clear of the tool bar fixed at the bottom of the viewport.
  await page.setViewportSize({ width: 1920, height: 900 });
  await page.goto(e2eUrls.demoUrl);
  await startReview(page);

  // The Group_Tool is off by default and works with the Element_Tool (Req 16.1).
  const groupToggle = toolButton(page, "Group");
  await expect(groupToggle).toHaveAttribute("aria-pressed", "false");
  await groupToggle.click();
  await expect(groupToggle).toHaveAttribute("aria-pressed", "true");
  await expect(toolButton(page, "Select element")).toHaveAttribute("aria-pressed", "true");

  // Click near the top-left corner of each element, so each is the selected element.
  for (const selector of GROUP_ELEMENTS) {
    const box = await rect(page.locator(selector));
    await page.mouse.click(box.x + 10, box.y + 10);
    // Each click adds a Group_Item and opens no Composer (Req 16.2).
    await expect(composerDialog(page)).toBeHidden();
  }
  const groupList = annotationTools(page).getByRole("list", { name: "Grouped items" });
  await expect(groupList.getByRole("listitem")).toHaveCount(3);

  await toolButton(page, "Done").click();
  const title = `Group flow ${shortId()}`;
  const created = await submitComposer(page, project.id, title);

  // One Feedback item: the Primary_Item in `anchor`, Group_Items 2 and 3 in `group`.
  const [primary, ...others] = GROUP_ELEMENTS;
  expect(await resolvesTo(page, created.anchor?.selector, primary)).toBe(true);
  const group = parseGroup(created.group);
  expect(group.items).toHaveLength(2);
  for (const [i, item] of group.items.entries()) {
    expect(item.area).toBeNull();
    expect(await resolvesTo(page, item.anchor.selector, others[i]!)).toBe(true);
  }
  expect((await owner.api.listFeedback(project.id)).map((f) => f.id)).toEqual([created.id]);

  // Req 16.8, 16.17: after a reload, three Pins with item numbers, each on its element.
  await page.reload();
  for (const [i, selector] of GROUP_ELEMENTS.entries()) {
    const pin = pinFor(page, `1.${i + 1}`, title);
    await expect(pin).toBeVisible();
    const element = page.locator(selector);
    await expect
      .poll(async () => contains(await rect(element), centerOf(await rect(pin))))
      .toBe(true);
  }
  await expect(pinFor(page, "1", title)).toHaveCount(0);

  // Every Pin opens the same thread (Req 16.9).
  const panel = feedbackPanel(page);
  for (const label of ["1.3", "1.1"]) {
    await pinFor(page, label, title).click();
    await expect(panel.getByRole("heading", { name: title })).toBeVisible();
    // The thread's badge; the hidden list view holds another one.
    await expect(
      panel.getByText("Group \u00b7 3 items", { exact: true }).filter({ visible: true }),
    ).toHaveCount(1);
  }
});

test("editing the Markup of Area_Feedback adds an Arrow and keeps the same thread", async ({
  page,
  owner,
  createDemoProject,
  prepareDemo,
}) => {
  const project = await createDemoProject(owner);
  await prepareDemo(page, owner, project.id);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(e2eUrls.demoUrl);
  await startReview(page);

  // Area_Feedback with a painted region and no Arrow.
  await toolButton(page, "Lasso").click();
  await drawLasso(page, await headingLasso(page));
  await toolButton(page, "Done").click();
  const title = `Edit flow ${shortId()}`;
  const created = await submitComposer(page, project.id, title);
  const before = parseArea(created.area);
  expect(before.arrows).toHaveLength(0);
  expect(created.markupVersion).toBe(1);
  const replyBody = `Reply before the edit ${shortId()}`;
  await owner.api.createReply(project.id, created.id, replyBody);

  // Open the thread from its Pin and choose "Edit markup" (Req 17.1, 17.2).
  await page.reload();
  await startReview(page);
  const pin = pinFor(page, "1", title);
  await expect(pin).toBeVisible();
  await pin.click();
  const panel = feedbackPanel(page);
  await expect(panel.getByRole("heading", { name: title })).toBeVisible();
  await panel.getByRole("button", { name: "Edit markup", exact: true }).click();
  const saveMarkup = annotationTools(page).getByRole("button", { name: "Save markup" });
  await expect(saveMarkup).toBeVisible();
  // The stored Pin is hidden while the draft is shown.
  await expect(pin).toHaveCount(0);

  // Add an Arrow to the stored painted shape and save (Req 17.3, 17.6).
  await toolButton(page, "Draw arrow").click();
  const arrow = await arrowToCta(page);
  await drawArrow(page, arrow.from, arrow.to);
  const patched = page.waitForResponse(
    (r) =>
      r.request().method() === "PATCH" &&
      r.url().endsWith(`/api/projects/${project.id}/feedback/${created.id}`),
  );
  await saveMarkup.click();
  const response = await patched;
  expect(response.status()).toBe(200);
  const edited = (await response.json()) as {
    id: string;
    area?: unknown;
    markupVersion?: number;
    markupEditedAt?: string | null;
  };
  expect(edited.id).toBe(created.id);
  expect(edited.markupVersion).toBe(2);
  expect(typeof edited.markupEditedAt).toBe("string");
  const after = parseArea(edited.area);
  expect(after.arrows).toHaveLength(1);
  expect(after.shape.length).toBeGreaterThan(0);
  await expect(saveMarkup).toBeHidden();

  // Req 17.14: after a reload the new Markup is drawn, and the thread is the same one, with its
  // Reply and "Markup edited".
  await page.reload();
  await expect(pin).toBeVisible();
  const options = { feedbackId: created.id, refSelector: HERO, pin: "1" };
  await expect
    .poll(async () => {
      const m = await measureMarkup(page, options);
      return m.shape !== null && m.arrows !== null;
    })
    .toBe(true);
  const [x1, y1, x2, y2] = after.arrows[0]!;
  const drawn = await measureMarkup(page, options);
  expectArrowDrawn(drawn.arrows!, mapPoint(drawn.ref, x1, y1), mapPoint(drawn.ref, x2, y2));
  expect(contains(await rect(page.locator(CTA)), mapPoint(drawn.ref, x2, y2))).toBe(true);

  await pin.click();
  await expect(panel.getByRole("heading", { name: title })).toBeVisible();
  await expect(panel.getByText(replyBody, { exact: true })).toBeVisible();
  // The thread shows the label with its time (Req 17.11).
  await expect(panel.locator('p[data-markup="edited"]')).toContainText(/^Markup edited \u00b7 \S/);

  const stored = await owner.api.getFeedback(project.id, created.id);
  expect(stored).toMatchObject({ id: created.id, title, status: "Open", markupVersion: 2 });
  expect((await owner.api.listFeedback(project.id)).map((f) => f.id)).toEqual([created.id]);
  expect((await owner.api.listReplies(project.id, created.id)).map((r) => r.body)).toEqual([
    replyBody,
  ]);
});
