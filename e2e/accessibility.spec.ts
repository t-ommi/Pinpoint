// Accessibility and layout (Req 29.4, 29.5, 29.7, 16.8): an axe scan of every Dashboard page,
// the Review_Workspace and the Demo_Site with the Widget; no horizontal page scrolling from 360
// to 1920 CSS pixels; keyboard traversal with the 2 px focus ring on Dashboard and Widget
// controls; and the Composer's focus handling with Escape.
//
// axe fails the test on serious and critical violations; minor and moderate ones are attached to
// the test report as annotations. The Next.js development tools badge (`nextjs-portal`, dev
// servers only) is not part of the Pinpoint_App and is skipped.
//
// Every test registers its own Users (fixtures.ts), so runs never share data and stay under the
// per-User write limit.
import { randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import type { Anchor } from "@pinpoint/shared";
import type { Page, TestInfo } from "@playwright/test";
import { e2eUrls } from "../playwright.config";
import { expect, test } from "./support/fixtures";
import type { ProjectDTO, SignedInUser } from "./support/fixtures";

const CTA = 'a[data-review-id="hero-cta"]';
const DEV_TOOLS_TAG = "NEXTJS-PORTAL";
const WIDGET_HOSTS = ["PINPOINT-ROOT", "PINPOINT-LAUNCHER"];
const WIDTHS = [360, 768, 1280, 1920] as const;
/** `--pp-focus-ring-width` in packages/shared design tokens (Req 29.4). */
const FOCUS_RING_WIDTH = "2px";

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

/** A Demo_Site Project with one Feedback on the hero CTA and one Reply. */
async function seedProject(
  owner: SignedInUser,
  createDemoProject: (owner: SignedInUser) => Promise<ProjectDTO>,
) {
  const project = await createDemoProject(owner);
  const feedback = await owner.api.createFeedback(project.id, {
    pageUrl: new URL("/", e2eUrls.demoUrl).href,
    title: `A11y ${randomUUID().slice(0, 8)}`,
    body: "Created by the accessibility acceptance test.",
    category: "Bug",
    anchor: CTA_ANCHOR,
  });
  await owner.api.createReply(project.id, feedback.id, "A Reply for the thread view.");
  return { project, feedback };
}

/** The Dashboard and Review_Workspace pages, by label. */
function dashboardPages(projectId: string, feedbackId: string): [string, string][] {
  const base = `/projects/${projectId}`;
  return [
    ["Project list", "/projects"],
    ["New project", "/projects/new"],
    ["Project overview", base],
    ["Feedback list", `${base}/feedback`],
    ["Thread view", `${base}/feedback/${feedbackId}`],
    ["Settings", `${base}/settings`],
    ["Review workspace", `${base}/review`],
  ];
}

/** Opens `path` and waits until its data has loaded. */
async function openDashboardPage(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  if (path.endsWith("/review")) {
    await expect(page.getByRole("switch", { name: "Review mode" })).toBeEnabled({
      timeout: 10_000,
    });
    await expect(
      page.getByRole("complementary", { name: "Feedback on this page" }).getByRole("listitem"),
    ).not.toHaveCount(0);
  }
  // Give late data requests a moment to settle. Bounded, because one stalled request (seen once
  // in the framed Demo_Site on the deployment) keeps the page from ever reaching networkidle.
  await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => undefined);
}

/** Fails on serious or critical axe violations; reports the others as annotations. */
async function scan(page: Page, label: string, testInfo: TestInfo): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).exclude("nextjs-portal").analyze();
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

/** Description of the focused element, looking through open shadow roots. */
type Focused = {
  tag: string;
  label: string;
  host: string | null;
  outlineWidth: string;
  outlineStyle: string;
};

function focused(page: Page): Promise<Focused | null> {
  return page.evaluate(() => {
    let el: Element | null = document.activeElement;
    let host: string | null = null;
    while (el?.shadowRoot) {
      host ??= el.tagName;
      const inner = el.shadowRoot.activeElement;
      if (inner === null) break;
      el = inner;
    }
    if (el === null || el === document.body) return null;
    const style = getComputedStyle(el);
    const label = (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 60);
    return {
      tag: el.tagName,
      label,
      host,
      outlineWidth: style.outlineWidth,
      outlineStyle: style.outlineStyle,
    };
  });
}

/** Presses Tab up to `max` times and returns each focused control, stopping when focus wraps. */
async function tabThrough(page: Page, max: number): Promise<Focused[]> {
  const seen: Focused[] = [];
  for (let i = 0; i < max; i++) {
    await page.keyboard.press("Tab");
    const f = await focused(page);
    if (f === null) {
      if (seen.length > 0) break;
      continue;
    }
    if (f.tag === DEV_TOOLS_TAG || f.host === DEV_TOOLS_TAG) continue;
    seen.push(f);
  }
  return seen;
}

function expectFocusRing(controls: Focused[], label: string): void {
  const missing = controls
    .filter((c) => c.outlineWidth !== FOCUS_RING_WIDTH || c.outlineStyle === "none")
    .map((c) => `${c.tag} "${c.label}" (${c.outlineStyle} ${c.outlineWidth})`);
  expect(missing, `${label}: focused controls without the 2 px focus ring`).toEqual([]);
}

test("Dashboard pages, the Review_Workspace and the Widget have no serious axe violations", async ({
  owner,
  createDemoProject,
  signedInContext,
  prepareDemo,
}, testInfo) => {
  test.setTimeout(120_000);
  const { project, feedback } = await seedProject(owner, createDemoProject);
  const context = await signedInContext(owner);
  // Open shadow roots let axe check the Widget UI in the Demo_Site and inside the iframe.
  await prepareDemo(context, owner, project.id);
  const page = await context.newPage();

  for (const [label, path] of dashboardPages(project.id, feedback.id)) {
    await openDashboardPage(page, path);
    await scan(page, label, testInfo);
  }

  // The Demo_Site with the Widget, the In_Page_Panel open on the thread.
  await page.goto(e2eUrls.demoUrl);
  const panel = page.locator("pinpoint-root").getByRole("region", { name: "Pinpoint feedback" });
  await panel.getByRole("button", { name: /^Feedback/ }).click();
  await panel.getByRole("button", { name: new RegExp(feedback.title) }).click();
  await expect(panel.getByRole("heading", { name: feedback.title })).toBeVisible();
  await scan(page, "Demo_Site with the Widget", testInfo);
});

test("no horizontal page scrolling from 360 to 1920 px on the Dashboard and the Demo_Site", async ({
  owner,
  createDemoProject,
  signedInContext,
  prepareDemo,
}) => {
  test.setTimeout(240_000);
  const { project, feedback } = await seedProject(owner, createDemoProject);
  const context = await signedInContext(owner);
  await prepareDemo(context, owner, project.id);
  const page = await context.newPage();
  const overflow = () =>
    page.evaluate(() => {
      const root = document.documentElement;
      return root.scrollWidth - root.clientWidth;
    });

  const failures: string[] = [];
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 800 });
    for (const [label, path] of dashboardPages(project.id, feedback.id)) {
      await openDashboardPage(page, path);
      const extra = await overflow();
      if (extra > 0) failures.push(`${label} at ${width}px: ${extra}px too wide`);
    }
    // The Demo_Site with the Widget's launcher, Pin and open In_Page_Panel.
    await page.goto(e2eUrls.demoUrl);
    const panel = page.locator("pinpoint-root").getByRole("region", { name: "Pinpoint feedback" });
    await panel.getByRole("button", { name: /^Feedback/ }).click();
    await expect(panel.getByRole("button", { name: new RegExp(feedback.title) })).toBeVisible();
    const extra = await overflow();
    if (extra > 0) failures.push(`Demo_Site with the Widget at ${width}px: ${extra}px too wide`);
  }
  expect(failures).toEqual([]);
});

test("Tab reaches every Dashboard control with the 2 px focus ring", async ({
  owner,
  createDemoProject,
  signedInPage,
}) => {
  const { project, feedback } = await seedProject(owner, createDemoProject);
  const page = await signedInPage(owner);
  for (const path of [
    `/projects/${project.id}`,
    `/projects/${project.id}/feedback/${feedback.id}`,
  ]) {
    await openDashboardPage(page, path);
    const controls = await tabThrough(page, 40);
    // The header links and Sign out, plus the page's own controls.
    expect(controls.length, path).toBeGreaterThan(5);
    expect(controls.map((c) => c.label)).toEqual(
      expect.arrayContaining(["Pinpoint", "Projects", "Account", "Sign out"]),
    );
    expectFocusRing(controls, path);
  }
});

test("Tab reaches the Widget controls with the focus ring, and Escape closes the Composer", async ({
  page,
  owner,
  createDemoProject,
  prepareDemo,
}) => {
  const { project, feedback } = await seedProject(owner, createDemoProject);
  await prepareDemo(page, owner, project.id);
  await page.goto(e2eUrls.demoUrl);
  const root = page.locator("pinpoint-root");
  const launcher = page.locator("pinpoint-launcher").getByRole("button");
  await expect(launcher).toHaveText("Start review");
  await expect(root.getByRole("button", { name: new RegExp(feedback.title) })).toBeVisible();

  // Tab through the page into the Widget: the launcher, the Pin and the panel toggle.
  const controls = (await tabThrough(page, 40)).filter(
    (c) => c.host !== null && WIDGET_HOSTS.includes(c.host),
  );
  const labels = controls.map((c) => c.label);
  expect(labels).toEqual(
    expect.arrayContaining([
      expect.stringContaining("Start review"),
      expect.stringMatching(new RegExp(`^Pin 1: ${feedback.title}`)),
      expect.stringMatching(/^Feedback/),
    ]),
  );
  expectFocusRing(controls, "Widget");

  // Review_Mode on; selecting the CTA (away from its Pin) opens the Composer with focus on its
  // first control, and Tab stays inside it with the focus ring.
  await launcher.click();
  await expect(launcher).toHaveText("Stop review");
  await page.locator(CTA).click({ position: { x: 6, y: 6 } });
  const composer = root.getByRole("dialog", { name: "New feedback" });
  await expect(composer).toBeVisible();
  await expect(composer.getByLabel("Feedback", { exact: true })).toBeFocused();
  const inComposer: Focused[] = [];
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press("Tab");
    const f = await focused(page);
    expect(f?.host, "focus stays in the Composer").toBe("PINPOINT-ROOT");
    if (f !== null) inComposer.push(f);
  }
  expectFocusRing(inComposer, "Composer");

  // Escape closes the Composer and returns focus to the selected element (Req 29.9).
  await page.keyboard.press("Escape");
  await expect(composer).toBeHidden();
  await expect(page.locator(CTA)).toBeFocused();
});
