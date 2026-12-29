// Core review flow (Req 34.1 to 34.5): account and Project setup through the Dashboard UI,
// Review_Mode on the Demo_Site, the saved Feedback checked through the API, Pin placement after
// reload, scroll and resize, and the Demo_Site behaving normally with Review_Mode off.
//
// Every test registers its own Users (fixtures.ts), so runs never share data and stay under the
// per-User write limit.
import { randomUUID } from "node:crypto";
import { normalizePageUrl } from "@pinpoint/shared";
import type { Locator, Page } from "@playwright/test";
import { e2eUrls } from "../playwright.config";
import { expect, test } from "./support/fixtures";

const CTA = 'a[data-review-id="hero-cta"]';
/** `CTA_CLICK_FLAG` in apps/demo/src/page.ts, set by the hero CTA click handler. */
const CTA_CLICK_FLAG = "pinpoint-demo:hero-cta-clicked";
/** `HIGHLIGHT_CLASS` in packages/annotation/src/styles.ts. */
const HIGHLIGHT_CLASS = "pp-highlight";
/** Time allowed for the Pin to follow its element after a scroll or resize (Req 34.4). */
const REPOSITION_BUDGET_MS = 100;

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const launcherButton = (page: Page) => page.locator("pinpoint-launcher").getByRole("button");
const composerDialog = (page: Page) =>
  page.locator("pinpoint-root").getByRole("dialog", { name: "New feedback" });
const pinFor = (page: Page, title: string) =>
  page
    .locator("pinpoint-root")
    .getByRole("button", { name: new RegExp(`^Pin \\d+: ${escapeRegExp(title)}, Open, Priority \\w+$`) });

async function rect(locator: Locator) {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("Element has no bounding box.");
  return box;
}

/** True when the center of `pin` lies inside the hero CTA's bounding rectangle. */
async function pinInsideCta(page: Page, pin: Locator): Promise<boolean> {
  const [p, c] = await Promise.all([rect(pin), rect(page.locator(CTA))]);
  const x = p.x + p.width / 2;
  const y = p.y + p.height / 2;
  return x >= c.x && x <= c.x + c.width && y >= c.y && y <= c.y + c.height;
}

/** Result of `measureReposition`; `ctaMoved` is how far the CTA moved, in px. */
type Timing = { inside: boolean; elapsed: number; ctaMoved: number };

type Change = { kind: "scroll"; top: number } | { kind: "resize"; width: number; height: number };

/**
 * Applies `change` and measures, in the page, how long the Pin's center takes to be inside the
 * CTA rectangle again. The clock starts when the scroll is made, or at the `resize` event. On
 * every animation frame the page checks the Pin; it stops at the first frame where the Pin is
 * inside, or once the budget has passed.
 */
async function measureReposition(page: Page, pin: Locator, change: Change): Promise<Timing> {
  await page.evaluate(() => {
    delete (window as { __ppArmed?: boolean }).__ppArmed;
  });
  const measured = pin.evaluate(
    (pinEl, { cta, budget, change }) =>
      new Promise<Timing>((resolve) => {
        const target = document.querySelector(cta);
        if (target === null) throw new Error("The CTA is missing.");
        const before = target.getBoundingClientRect();
        const inside = () => {
          const p = pinEl.getBoundingClientRect();
          const c = target.getBoundingClientRect();
          const x = p.left + p.width / 2;
          const y = p.top + p.height / 2;
          return x >= c.left && x <= c.right && y >= c.top && y <= c.bottom;
        };
        const poll = (start: number) => {
          const tick = () => {
            const elapsed = performance.now() - start;
            const now = inside();
            if (now || elapsed > budget) {
              const after = target.getBoundingClientRect();
              const ctaMoved = Math.hypot(after.left - before.left, after.top - before.top);
              resolve({ inside: now, elapsed, ctaMoved });
              return;
            }
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        };
        if (change.kind === "scroll") {
          const start = performance.now();
          window.scrollBy({ top: change.top, behavior: "instant" });
          poll(start);
        } else {
          window.addEventListener("resize", () => poll(performance.now()), { once: true });
          (window as { __ppArmed?: boolean }).__ppArmed = true;
        }
      }),
    { cta: CTA, budget: REPOSITION_BUDGET_MS, change },
  );
  if (change.kind === "resize") {
    await page.waitForFunction(() => (window as { __ppArmed?: boolean }).__ppArmed === true);
    await page.setViewportSize({ width: change.width, height: change.height });
  }
  return measured;
}

test("a visitor registers, signs out, signs in, creates a Project and sees it listed", async ({
  page,
  uniqueEmail,
  uniqueName,
}) => {
  const name = uniqueName("visitor");
  const email = uniqueEmail("visitor");
  const password = `E2e-${randomUUID()}`;
  const demoOrigin = new URL(e2eUrls.demoUrl).origin;

  // Register (Req 4.1): the Session starts and the Dashboard opens.
  await page.goto("/register");
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/projects$/);

  // Sign out from the Dashboard header.
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login(\?|$)/);
  await page.goto("/projects");
  await expect(page).toHaveURL(/\/login(\?|$)/);

  // Sign in with the same credentials.
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/projects$/);

  // Create a Project for the Demo_Site.
  const projectName = uniqueName("project");
  await page.getByRole("link", { name: "New project" }).first().click();
  await expect(page).toHaveURL(/\/projects\/new$/);
  await page.getByLabel("Project name").fill(projectName);
  await page.getByLabel("Base URL").fill(e2eUrls.demoUrl);
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page).toHaveURL(/\/projects\/[0-9a-f-]{36}$/);
  const projectId = new URL(page.url()).pathname.split("/").at(-1) ?? "";

  // Allowed_Origins holds the Demo_Site origin, saved through the settings form.
  await page.goto(`/projects/${projectId}/settings`);
  const origin = page.getByRole("textbox", { name: "Allowed origin 1", exact: true });
  await origin.fill(demoOrigin);
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByText("Settings saved.").first()).toBeVisible();
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Allowed origin 1", exact: true })).toHaveValue(
    demoOrigin,
  );
  await expect(page.getByRole("textbox", { name: "Allowed origin 2", exact: true })).toHaveCount(0);

  // The Project is listed on the Dashboard.
  await page.goto("/projects");
  await expect(page.getByRole("link", { name: projectName })).toHaveAttribute(
    "href",
    `/projects/${projectId}`,
  );
});

test("Review_Mode Feedback on the hero CTA is saved, checked through the API and pinned", async ({
  page,
  owner,
  createDemoProject,
  prepareDemo,
}) => {
  const project = await createDemoProject(owner);
  await prepareDemo(page, owner, project.id);
  // Wide and short, so the page can scroll and a narrower viewport moves the centered CTA.
  await page.setViewportSize({ width: 1600, height: 480 });

  await page.goto(e2eUrls.demoUrl);
  const pageUrl = page.url();
  const launcher = launcherButton(page);
  await expect(launcher).toHaveText("Start review");
  await launcher.click();
  await expect(launcher).toHaveText("Stop review");

  // Req 34.2: hovering outlines the CTA.
  const cta = page.locator(CTA);
  await cta.hover();
  const outline = page.locator("pinpoint-root").locator(`.${HIGHLIGHT_CLASS}`);
  await expect(outline).toBeVisible();
  await expect
    .poll(async () => {
      const [o, c] = await Promise.all([rect(outline), rect(cta)]);
      return Math.max(
        Math.abs(o.x - c.x),
        Math.abs(o.y - c.y),
        Math.abs(o.width - c.width),
        Math.abs(o.height - c.height),
      );
    })
    .toBeLessThanOrEqual(1);

  // Clicking opens the Composer; no navigation and no click handler effect.
  await cta.click();
  const composer = composerDialog(page);
  await expect(composer).toBeVisible();
  expect(page.url()).toBe(pageUrl);
  await expect(page.locator("#click-log")).toBeEmpty();
  expect(
    await page.evaluate((key) => window.sessionStorage.getItem(key), CTA_CLICK_FLAG),
  ).toBeNull();

  // Req 34.3: submit, then read the Feedback back through the API.
  const title = `Core flow ${randomUUID().slice(0, 8)}`;
  const body = "Created by the core review flow acceptance test.";
  await composer.getByLabel("Feedback", { exact: true }).fill(`${title}\n${body}`);
  await composer.getByLabel("Category").selectOption("Bug");
  await composer.getByLabel("Priority").selectOption("Medium");
  const created = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" && r.url().endsWith(`/api/projects/${project.id}/feedback`),
  );
  await composer.getByRole("button", { name: "Add feedback" }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  const { id: feedbackId } = (await response.json()) as { id: string };
  await expect(composer).toBeHidden();

  const feedback = await owner.api.getFeedback(project.id, feedbackId);
  const canonical = normalizePageUrl(pageUrl);
  if (!canonical.ok) throw new Error("The Demo_Site URL did not normalize.");
  expect(feedback).toMatchObject({
    id: feedbackId,
    projectId: project.id,
    authorId: owner.account.id,
    authorName: owner.account.name,
    canonicalUrl: canonical.value,
    title,
    body,
    category: "Bug",
    status: "Open",
  });
  const listed = await owner.api.listFeedback(project.id, { pageUrl });
  expect(listed.map((f) => [f.id, f.pageId])).toEqual([[feedbackId, feedback.pageId]]);
  const selector = (feedback.anchor as { selector?: unknown } | null)?.selector;
  expect(typeof selector).toBe("string");
  expect(
    await page.evaluate(
      ({ selector, cta }) => document.querySelector(selector) === document.querySelector(cta),
      { selector: selector as string, cta: CTA },
    ),
  ).toBe(true);

  // Req 34.4: after a reload the Pin is inside the CTA.
  await page.reload();
  const pin = pinFor(page, title);
  await expect(pin).toBeVisible();
  await expect.poll(() => pinInsideCta(page, pin)).toBe(true);

  // Within 100 ms after a scroll. The CTA moves further than its own height, so a Pin left in
  // place would be outside it.
  const scrolled = await measureReposition(page, pin, { kind: "scroll", top: 120 });
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  expect(scrolled.ctaMoved).toBeGreaterThan((await rect(page.locator(CTA))).height);
  expect(scrolled.inside).toBe(true);
  expect(scrolled.elapsed).toBeLessThanOrEqual(REPOSITION_BUDGET_MS);

  // Within 100 ms after a viewport resize. The CTA moves further than its own width.
  const resized = await measureReposition(page, pin, { kind: "resize", width: 640, height: 560 });
  expect(resized.ctaMoved).toBeGreaterThan((await rect(page.locator(CTA))).width);
  expect(resized.inside).toBe(true);
  expect(resized.elapsed).toBeLessThanOrEqual(REPOSITION_BUDGET_MS);
  expect(await pinInsideCta(page, pin)).toBe(true);
});

test("with Review_Mode off, navigation and the hero CTA handler work and no Composer opens", async ({
  page,
  owner,
  createDemoProject,
  prepareDemo,
}) => {
  const project = await createDemoProject(owner);
  await prepareDemo(page, owner, project.id);

  await page.goto(e2eUrls.demoUrl);
  const launcher = launcherButton(page);
  // Turn Review_Mode on and off again, so "off" is the result of the control.
  await expect(launcher).toHaveText("Start review");
  await launcher.click();
  await expect(launcher).toHaveText("Stop review");
  await launcher.click();
  await expect(launcher).toHaveText("Start review");

  // A navigation link loads the linked page.
  const aboutUrl = new URL("/about.html", e2eUrls.demoUrl).href;
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "About" }).click();
  await expect(page).toHaveURL(aboutUrl);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("About us");
  await expect(launcherButton(page)).toHaveText("Start review");

  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Home" }).click();
  await expect(page).toHaveURL(new URL("/", e2eUrls.demoUrl).href);
  await expect(launcherButton(page)).toHaveText("Start review");

  // The CTA runs its click handler and follows its link; no Composer opens.
  await page.locator(CTA).click();
  await expect(page).toHaveURL(aboutUrl);
  expect(
    await page.evaluate((key) => window.sessionStorage.getItem(key), CTA_CLICK_FLAG),
  ).not.toBeNull();
  await expect(page.locator("#click-log")).toHaveText(/^Hero CTA clicked at /);
  await expect(launcherButton(page)).toHaveText("Start review");
  await expect(composerDialog(page)).toHaveCount(0);
});
