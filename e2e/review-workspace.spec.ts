// Review_Workspace (Req 25.1 to 25.6, 25.8, 25.9) and the embed fallback (Req 27.1, 27.2).
//
// The Demo_Site is framed by the Pinpoint_App: its dev and preview servers send
// `frame-ancestors 'self' <APP_URL origin>` (apps/demo/src/frame-headers.ts) and vercel.json does
// the same in production. Init scripts added to the browser context also run in the iframe, so
// `useDemoProject` points the framed Widget at the test's Project, and `openShadowRoots` lets
// locators reach the Widget UI inside the frame. The framed Widget gets its Review_Token through
// the Bridge handshake (no popup and no stored token).
//
// Every test registers its own Users (fixtures.ts), so runs never share data and stay under the
// per-User write limit.
import { randomUUID } from "node:crypto";
import { normalizePageUrl, type Anchor } from "@pinpoint/shared";
import type { Frame, Locator, Page } from "@playwright/test";
import { e2eUrls } from "../playwright.config";
import { expect, openShadowRoots, test, useDemoProject } from "./support/fixtures";
import type { SignedInUser } from "./support/fixtures";

const CTA = 'a[data-review-id="hero-cta"]';
/** `SELECTION_CLASS` and `HIGHLIGHT_CLASS` in packages/annotation/src/styles.ts. */
const SELECTION_CLASS = "pp-selection";
const HIGHLIGHT_CLASS = "pp-highlight";
const NOT_FOUND_TEXT = "The element for this Feedback was not found on the current Page.";

/** The Anchor the Anchor_Generator records for the Demo_Site hero CTA. */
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

/** An Anchor that matches nothing on the Demo_Site, so its Feedback is Unlocated_Feedback. */
const MISSING_ANCHOR: Anchor = {
  ...CTA_ANCHOR,
  selector: 'a[data-review-id="removed-promo"]',
  stableAttributes: { "data-review-id": "removed-promo" },
  textExcerpt: "Summer promotion",
};

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const shortId = () => randomUUID().slice(0, 8);

function canonical(url: string): string {
  const result = normalizePageUrl(url);
  if (!result.ok) throw new Error("A Demo_Site URL did not normalize.");
  return result.value;
}

const homeUrl = new URL("/", e2eUrls.demoUrl).href;
const aboutUrl = new URL("/about.html", e2eUrls.demoUrl).href;

function createFeedback(user: SignedInUser, projectId: string, pageUrl: string, anchor: Anchor) {
  return user.api.createFeedback(projectId, {
    pageUrl,
    title: `Workspace ${shortId()}`,
    body: "Created by the Review_Workspace acceptance test.",
    category: "Design",
    anchor,
  });
}

const frameElement = (page: Page) => page.locator('iframe[title^="Reviewed site for"]');

async function contentFrame(page: Page): Promise<Frame> {
  const handle = await frameElement(page).elementHandle();
  const frame = await handle?.contentFrame();
  if (!frame) throw new Error("The Review_Workspace iframe has no content frame.");
  return frame;
}

async function rect(locator: Locator) {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("Element has no bounding box.");
  return box;
}

/** Largest difference between two rectangles' edges, in CSS pixels. */
async function rectDistance(a: Locator, b: Locator): Promise<number> {
  const [r, s] = await Promise.all([rect(a), rect(b)]);
  return Math.max(
    Math.abs(r.x - s.x),
    Math.abs(r.y - s.y),
    Math.abs(r.width - s.width),
    Math.abs(r.height - s.height),
  );
}

test("the Review_Workspace connects to the framed Widget and syncs threads, Pins and the page", async ({
  owner,
  createDemoProject,
  signedInContext,
}) => {
  const project = await createDemoProject(owner);
  const located = await createFeedback(owner, project.id, homeUrl, CTA_ANCHOR);
  const unlocated = await createFeedback(owner, project.id, homeUrl, MISSING_ANCHOR);
  const onAbout = await createFeedback(owner, project.id, aboutUrl, CTA_ANCHOR);

  const context = await signedInContext(owner);
  await openShadowRoots(context);
  await useDemoProject(context, project.id);
  const page = await context.newPage();
  // Short, so the framed page (70vh high) can scroll the CTA out of view.
  await page.setViewportSize({ width: 1600, height: 640 });
  await page.goto(`/projects/${project.id}/review`);

  // Req 25.1: toolbar with the Project name, the Canonical_URL, the toggle off and the open count.
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(project.name);
  await expect(frameElement(page)).toHaveAttribute("src", project.baseUrl);
  const currentUrl = page.getByTestId("current-url");
  await expect(currentUrl).toHaveText(canonical(homeUrl));
  const toggle = page.getByRole("switch", { name: "Review mode" });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(page.getByText("2 open", { exact: true })).toBeVisible();

  // Req 25.2: the handshake completes (the toggle is enabled) and the sidebar lists the Page's
  // Feedback with Pin number, title, Category and Status.
  await expect(toggle).toBeEnabled({ timeout: 10_000 });
  const sidebar = page.getByRole("complementary", { name: "Feedback on this page" });
  const entries = sidebar.locator("li[data-feedback-id]");
  await expect(entries).toHaveCount(2, { timeout: 2_000 });
  const entry = (id: string) => sidebar.locator(`li[data-feedback-id="${id}"]`);
  const entryButton = (id: string) => entry(id).locator("button[aria-expanded]");
  await expect(entryButton(located.id)).toContainText(located.title);
  await expect(entry(located.id).getByRole("img", { name: "Pin 1" })).toBeVisible();
  await expect(entry(unlocated.id).getByRole("img", { name: "Pin 2" })).toBeVisible();
  for (const id of [located.id, unlocated.id]) {
    await expect(entryButton(id)).toContainText("Design");
    await expect(entryButton(id)).toContainText("Open");
  }
  await expect(entryButton(unlocated.id)).toContainText("Unlocated");
  await expect(entryButton(located.id)).not.toContainText("Unlocated");

  const frame = await contentFrame(page);
  const frameRoot = frame.locator("pinpoint-root");
  const pin = frameRoot.getByRole("button", {
    name: new RegExp(`^Pin 1: ${escapeRegExp(located.title)}, Open, Priority Low$`),
  });
  await expect(pin).toBeVisible();
  const frameCta = frame.locator(CTA);
  const ctaInFrameViewport = () =>
    frameCta.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return r.bottom > 0 && r.top < window.innerHeight;
    });

  // Req 25.4: selecting a located thread scrolls its element into view, outlines it and marks
  // only its Pin as active.
  await frame.evaluate(() =>
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }),
  );
  expect(await ctaInFrameViewport()).toBe(false);
  await entryButton(located.id).click();
  await expect(entryButton(located.id)).toHaveAttribute("aria-expanded", "true");
  await expect.poll(ctaInFrameViewport, { timeout: 500 }).toBe(true);
  const selection = frameRoot.locator(`.${SELECTION_CLASS}`);
  await expect(selection).toBeVisible({ timeout: 500 });
  await expect.poll(() => rectDistance(selection, frameCta)).toBeLessThanOrEqual(1);
  await expect(pin).toHaveAttribute("aria-current", "true");
  await expect(frameRoot.locator('[aria-current="true"]')).toHaveCount(1);

  // Collapse it again, then activate the Pin: the sidebar selects and shows that thread
  // (Req 25.3).
  await entryButton(located.id).click();
  await expect(entry(located.id)).not.toHaveAttribute("data-selected", /.*/);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await pin.click();
  await expect(entry(located.id)).toHaveAttribute("data-selected", "true", { timeout: 500 });
  await expect(entry(located.id)).toBeInViewport();

  // Req 25.9: an Unlocated thread opens with the not-found note; the iframe does not scroll and
  // no Pin is active.
  await frame.evaluate(() =>
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }),
  );
  const scrollBefore = await frame.evaluate(() => window.scrollY);
  expect(scrollBefore).toBeGreaterThan(0);
  await entryButton(unlocated.id).click();
  await expect(entry(unlocated.id)).toHaveAttribute("data-selected", "true");
  await expect(entry(unlocated.id).getByText(NOT_FOUND_TEXT)).toBeVisible();
  await expect(frameRoot.locator('[aria-current="true"]')).toHaveCount(0);
  await expect(selection).toBeHidden();
  expect(await frame.evaluate(() => window.scrollY)).toBe(scrollBefore);

  // Req 25.5: the toolbar toggle turns Review_Mode on and off in the Widget.
  const frameLauncher = frame.locator("pinpoint-launcher").getByRole("button");
  await expect(frameLauncher).toHaveText("Start review");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await expect(frameLauncher).toHaveText("Stop review", { timeout: 500 });
  // Away from the center, where the CTA's Pin sits.
  await frameCta.hover({ position: { x: 6, y: 6 } });
  await expect(frameRoot.locator(`.${HIGHLIGHT_CLASS}`)).toBeVisible();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(frameLauncher).toHaveText("Start review", { timeout: 500 });

  // Req 25.6: presets set the iframe width without reloading the framed page.
  await frame.evaluate(() => {
    (window as { __ppNoReload?: boolean }).__ppNoReload = true;
  });
  const presets: [string, number][] = [
    ["Desktop 1280px", 1280],
    ["Tablet 768px", 768],
    ["Mobile 375px", 375],
  ];
  for (const [label, width] of presets) {
    const button = page.getByRole("button", { name: label, exact: true });
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect.poll(async () => (await rect(frameElement(page))).width).toBe(width);
    expect(await frame.evaluate(() => window.innerWidth)).toBe(width);
  }
  await page.getByRole("button", { name: "Full width", exact: true }).click();
  expect(
    await frame.evaluate(() => (window as { __ppNoReload?: boolean }).__ppNoReload === true),
  ).toBe(true);

  // Req 25.8: navigating inside the iframe updates the URL, the open count and the sidebar, and
  // clears the selection.
  await frame
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "About" })
    .click();
  await expect(currentUrl).toHaveText(canonical(aboutUrl), { timeout: 2_000 });
  await expect(page.getByText("1 open", { exact: true })).toBeVisible({ timeout: 2_000 });
  await expect(entries).toHaveCount(1, { timeout: 2_000 });
  await expect(entryButton(onAbout.id)).toContainText(onAbout.title);
  await expect(sidebar.locator("li[data-selected]")).toHaveCount(0);
});

// Bug condition (review-workspace-iframe-visibility, Req 1.1 to 1.3 / 2.1 to 2.3): with a long
// Feedback list the iframe must stay in the viewport while the reviewer scrolls the sidebar or
// selects an entry. Soft assertions, so one run reports every failing case.
test("the iframe stays in the viewport with 30 Feedback items on one Page", async ({
  owner,
  createDemoProject,
  signedInContext,
}) => {
  test.setTimeout(240_000);
  const project = await createDemoProject(owner);
  // The API allows 30 rate-limited writes per 60 s per User and the Project creation is one of
  // them, so wait out the window once if a write is refused.
  for (let n = 1; n <= 30; n += 1) {
    const create = () => createFeedback(owner, project.id, homeUrl, CTA_ANCHOR);
    try {
      await create();
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 61_000));
      await create();
    }
  }

  const context = await signedInContext(owner);
  await openShadowRoots(context);
  await useDemoProject(context, project.id);
  const page = await context.newPage();
  const sidebar = page.getByRole("complementary", { name: "Feedback on this page" });
  const entries = sidebar.locator("li[data-feedback-id]");

  const open = async (width: number, height: number) => {
    await page.setViewportSize({ width, height });
    await page.goto(`/projects/${project.id}/review`);
    await expect(entries).toHaveCount(30, { timeout: 10_000 });
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    await expect(frameElement(page)).toBeInViewport();
  };

  // 1280x720, scroll to the last sidebar entry (Req 1.1).
  await open(1280, 720);
  await entries.last().scrollIntoViewIfNeeded();
  await expect.soft(entries.last()).toBeInViewport();
  await expect
    .soft(frameElement(page), "iframe in viewport after scrolling to the last entry (1280x720)")
    .toBeInViewport();

  // 1280x720, select Pin 25 (Req 1.2).
  await open(1280, 720);
  const pin25 = entries.filter({ has: page.getByRole("img", { name: "Pin 25", exact: true }) });
  await pin25.locator("button[aria-expanded]").click();
  await expect.soft(pin25).toHaveAttribute("data-selected", "true");
  await expect
    .soft(frameElement(page), "iframe in viewport after selecting Pin 25 (1280x720)")
    .toBeInViewport();

  // 800x900, below the large breakpoint, the sidebar is stacked under the iframe (Req 1.3).
  await open(800, 900);
  const narrowPin25 = entries.filter({
    has: page.getByRole("img", { name: "Pin 25", exact: true }),
  });
  await narrowPin25.scrollIntoViewIfNeeded();
  await narrowPin25.locator("button[aria-expanded]").click();
  await expect.soft(narrowPin25).toHaveAttribute("data-selected", "true");
  await expect
    .soft(frameElement(page), "iframe in viewport after selecting Pin 25 (800x900)")
    .toBeInViewport();
});

// Preservation (review-workspace-iframe-visibility, Req 3.1, 3.6): a short Feedback list keeps the
// side-by-side layout and the preset width at the large breakpoint, and the page does not scroll
// horizontally at 360 px.
test("with 2 Feedback items the iframe and sidebar sit side by side and 360 px has no horizontal scroll", async ({
  owner,
  createDemoProject,
  signedInContext,
}) => {
  const project = await createDemoProject(owner);
  await createFeedback(owner, project.id, homeUrl, CTA_ANCHOR);
  await createFeedback(owner, project.id, homeUrl, CTA_ANCHOR);

  const context = await signedInContext(owner);
  await openShadowRoots(context);
  await useDemoProject(context, project.id);
  const page = await context.newPage();
  const sidebar = page.getByRole("complementary", { name: "Feedback on this page" });
  const entries = sidebar.locator("li[data-feedback-id]");

  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(`/projects/${project.id}/review`);
  await expect(entries).toHaveCount(2, { timeout: 10_000 });

  // Req 3.1: side by side, and the iframe uses the width of the selected preset.
  const [frameBox, sidebarBox] = await Promise.all([rect(frameElement(page)), rect(sidebar)]);
  expect(frameBox.x + frameBox.width).toBeLessThanOrEqual(sidebarBox.x + 1);
  expect(frameBox.y).toBeLessThan(sidebarBox.y + sidebarBox.height);
  expect(sidebarBox.y).toBeLessThan(frameBox.y + frameBox.height);
  const tablet = page.getByRole("button", { name: "Tablet 768px", exact: true });
  await tablet.click();
  await expect(tablet).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await rect(frameElement(page))).width).toBe(768);
  const desktop = page.getByRole("button", { name: "Desktop 1280px", exact: true });
  await desktop.click();
  await expect(desktop).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await rect(frameElement(page))).width).toBe(1280);
  // The sidebar stays beside the iframe, to its right.
  const [wide, side] = await Promise.all([rect(frameElement(page)), rect(sidebar)]);
  expect(side.x).toBeGreaterThanOrEqual(wide.x);

  // Req 3.6: no horizontal page scroll at 360 px.
  await page.setViewportSize({ width: 360, height: 720 });
  await page.goto(`/projects/${project.id}/review`);
  await expect(entries).toHaveCount(2, { timeout: 10_000 });
  const overflow = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(overflow.scroll).toBeLessThanOrEqual(overflow.client);
});

test("a site that refuses framing shows the embed fallback, which opens it in a new tab", async ({
  owner,
  createDemoProject,
  signedInContext,
  prepareDemo,
}) => {
  test.setTimeout(60_000);
  const project = await createDemoProject(owner);
  const context = await signedInContext(owner);
  // The new tab gets the Widget signed in, so its In_Page_Panel can be checked (Req 27.3).
  await prepareDemo(context, owner, project.id);
  const page = await context.newPage();

  // The framed Demo_Site documents forbid every ancestor, like a site with
  // `frame-ancestors 'none'`. Only this tab is routed; the new tab loads the site unchanged.
  const demoOrigin = new URL(e2eUrls.demoUrl).origin;
  let blocked = 0;
  await page.route(
    (url) => url.origin === demoOrigin,
    async (route) => {
      if (route.request().resourceType() !== "document") return route.continue();
      const response = await route.fetch();
      blocked += 1;
      await route.fulfill({
        response,
        headers: { ...response.headers(), "content-security-policy": "frame-ancestors 'none'" },
      });
    },
  );

  const started = Date.now();
  await page.goto(`/projects/${project.id}/review`);
  const fallback = page.getByRole("status").filter({ hasText: "cannot be embedded" });
  await expect(fallback).toBeVisible({ timeout: 15_000 });
  expect(Date.now() - started).toBeGreaterThanOrEqual(9_000);
  expect(blocked).toBeGreaterThan(0);
  // No handshake happened, so the toolbar toggle stays disabled.
  await expect(page.getByRole("switch", { name: "Review mode" })).toBeDisabled();

  // Req 27.2: the button opens the Base_URL (the iframe loaded no other URL) in a new tab and
  // keeps the Review_Workspace open.
  const openButton = fallback.getByRole("link", { name: "Open in new tab" });
  await expect(openButton).toHaveAttribute("target", "_blank");
  const [opened] = await Promise.all([context.waitForEvent("page"), openButton.click()]);
  await opened.waitForLoadState();
  expect(canonical(opened.url())).toBe(canonical(project.baseUrl));
  expect(page.isClosed()).toBe(false);
  await expect(fallback).toBeVisible();

  // The site works in the new tab, where the Widget uses its In_Page_Panel (Req 27.3).
  await expect(opened.locator("pinpoint-launcher").getByRole("button")).toHaveText("Start review");
  await expect(
    opened.locator("pinpoint-root").getByRole("region", { name: "Pinpoint feedback" }),
  ).toBeVisible();
});
