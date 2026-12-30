// Feedback improvements: Priority and the Urgent_Section (Req 5.5, 8.1), editing with
// Edit_Confirmation, the Edited_Marker and history (Req 9.14, 11.1, 12.9), deletion with
// Delete_Confirmation as author and as Owner and the Deleted_View (Req 13.3, 15.4), and the
// Recreate_Action from a Dashboard thread (Req 4.2, 4.4, 4.6).
//
// Every test registers its own Users (fixtures.ts), so runs never share data.
import { randomUUID } from "node:crypto";
import type { Anchor } from "@pinpoint/shared";
import type { Page } from "@playwright/test";
import { e2eUrls } from "../playwright.config";
import { expect, openShadowRoots, test, useDemoProject } from "./support/fixtures";
import type { SignedInUser } from "./support/fixtures";

const CTA = 'a[data-review-id="hero-cta"]';
const shortId = () => randomUUID().slice(0, 8);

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

const homeUrl = new URL("/", e2eUrls.demoUrl).href;

function createFeedback(user: SignedInUser, projectId: string, label: string) {
  return user.api.createFeedback(projectId, {
    pageUrl: homeUrl,
    title: `${label} ${shortId()}`,
    body: "Created by the feedback improvements acceptance test.",
    category: "Design",
    anchor: CTA_ANCHOR,
    priority: "Low",
  });
}

const threadUrl = (projectId: string, feedbackId: string) =>
  `/projects/${projectId}/feedback/${feedbackId}`;

async function confirmIn(page: Page, dialogName: string, buttonName: string) {
  const dialog = page.getByRole("dialog", { name: dialogName });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: buttonName, exact: true }).click();
  await expect(dialog).toBeHidden();
}

test("Feedback submitted with a Priority appears in the Urgent_Section", async ({
  page,
  owner,
  createDemoProject,
  prepareDemo,
  signedInPage,
}) => {
  const project = await createDemoProject(owner);
  await prepareDemo(page, owner, project.id);
  await page.goto(e2eUrls.demoUrl);

  const launcher = page.locator("pinpoint-launcher").getByRole("button");
  await launcher.click();
  await page.locator(CTA).click();
  const composer = page.locator("pinpoint-root").getByRole("dialog", { name: "New feedback" });
  await expect(composer).toBeVisible();

  // Req 5.5: the Priority starts as None and blocks submission.
  const title = `Urgent ${shortId()}`;
  await composer.getByLabel("Feedback", { exact: true }).fill(`${title}\nNeeds attention.`);
  await composer.getByRole("button", { name: "Add feedback" }).click();
  await expect(composer.getByText("Choose a Priority", { exact: false })).toBeVisible();
  await composer.getByLabel("Priority").selectOption("Urgent");
  const created = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" && r.url().endsWith(`/api/projects/${project.id}/feedback`),
  );
  await composer.getByRole("button", { name: "Add feedback" }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  const { id } = (await response.json()) as { id: string };
  expect((await owner.api.getFeedback(project.id, id)).priority).toBe("Urgent");

  // Req 8.1: the Project overview lists it under urgent unresolved feedback.
  const dashboard = await signedInPage(owner);
  await dashboard.goto(`/projects/${project.id}`);
  const section = dashboard.getByRole("region", { name: "Urgent unresolved feedback" });
  await expect(section.getByRole("link", { name: title })).toHaveAttribute(
    "href",
    threadUrl(project.id, id),
  );
});

test("an author edits Feedback with confirmation and sees the Edited_Marker and history", async ({
  owner,
  createDemoProject,
  addMember,
  signedInPage,
}) => {
  const project = await createDemoProject(owner);
  const reviewer = await addMember(owner, project.id, "Reviewer");
  const feedback = await createFeedback(reviewer, project.id, "Edit me");
  const page = await signedInPage(reviewer);
  await page.goto(threadUrl(project.id, feedback.id));
  await expect(page.getByTestId("edited-marker")).toHaveCount(0);

  const newTitle = `Edited ${shortId()}`;
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByLabel("Feedback text").fill(`${newTitle}\nUpdated body.`);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await confirmIn(page, "Save this change?", "Save change");

  // Req 11.1: the marker shows next to the creation time.
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(newTitle);
  await expect(page.getByTestId("edited-marker")).toBeVisible();

  // Req 12.9: the history lists the current and the original version.
  await page.getByRole("button", { name: "View history", exact: true }).click();
  const history = page.getByRole("dialog", { name: "Feedback history" });
  await expect(history.getByRole("listitem", { name: "Version 2, Current" })).toContainText(
    newTitle,
  );
  await expect(history.getByRole("listitem", { name: "Version 1, Original" })).toContainText(
    feedback.title,
  );
  expect((await reviewer.api.getFeedback(project.id, feedback.id)).title).toBe(newTitle);
});

test("an author and an Owner delete Feedback with confirmation, and the Owner finds both in the Deleted_View", async ({
  owner,
  createDemoProject,
  addMember,
  signedInPage,
}) => {
  const project = await createDemoProject(owner);
  const reviewer = await addMember(owner, project.id, "Reviewer");
  const byAuthor = await createFeedback(reviewer, project.id, "Author deletes");
  const byOwner = await createFeedback(reviewer, project.id, "Owner deletes");

  // The author deletes their own Feedback.
  const reviewerPage = await signedInPage(reviewer);
  await reviewerPage.goto(threadUrl(project.id, byAuthor.id));
  await reviewerPage.getByRole("button", { name: "Delete", exact: true }).click();
  await confirmIn(reviewerPage, "Delete this Feedback?", "Delete Feedback");
  await expect(reviewerPage).toHaveURL(new RegExp(`/projects/${project.id}/feedback(\\?|$)`));

  // The Owner deletes someone else's Feedback.
  const ownerPage = await signedInPage(owner);
  await ownerPage.goto(threadUrl(project.id, byOwner.id));
  await ownerPage.getByRole("button", { name: "Delete", exact: true }).click();
  await confirmIn(ownerPage, "Delete this Feedback?", "Delete Feedback");
  await expect(ownerPage).toHaveURL(new RegExp(`/projects/${project.id}/feedback(\\?|$)`));

  // Req 13.3: neither shows in the normal list.
  expect(await owner.api.listFeedback(project.id)).toEqual([]);

  // Req 15.4: the Owner finds both in the Deleted_View, with who deleted them.
  await ownerPage.goto(`/projects/${project.id}/feedback/deleted`);
  const items = ownerPage.getByRole("listitem").filter({ hasText: "Deleted by" });
  const authorItem = items.filter({ hasText: byAuthor.title });
  const ownerItem = items.filter({ hasText: byOwner.title });
  await expect(authorItem).toContainText(`Deleted by ${reviewer.account.name}`);
  await expect(ownerItem).toContainText(`Deleted by ${owner.account.name}`);
});

test("Recreate from a Dashboard thread opens the workspace at the captured size and scroll position", async ({
  page,
  owner,
  createDemoProject,
  prepareDemo,
  signedInContext,
}) => {
  test.setTimeout(60_000);
  const project = await createDemoProject(owner);
  const size = { width: 1100, height: 500 };
  await prepareDemo(page, owner, project.id);
  await page.setViewportSize(size);
  await page.goto(e2eUrls.demoUrl);
  await page.evaluate(() => window.scrollTo({ top: 60, behavior: "instant" }));
  const scrolled = await page.evaluate(() => window.scrollY);
  expect(scrolled).toBeGreaterThan(0);

  await page.locator("pinpoint-launcher").getByRole("button").click();
  await page.locator(CTA).click();
  const composer = page.locator("pinpoint-root").getByRole("dialog", { name: "New feedback" });
  const title = `Recreate ${shortId()}`;
  await composer.getByLabel("Feedback", { exact: true }).fill(`${title}\nCaptured while scrolled.`);
  await composer.getByLabel("Priority").selectOption("Medium");
  const created = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" && r.url().endsWith(`/api/projects/${project.id}/feedback`),
  );
  await composer.getByRole("button", { name: "Add feedback" }).click();
  const { id } = (await (await created).json()) as { id: string };
  const environment = (await owner.api.getFeedback(project.id, id)).environment as {
    scrollY: number | null;
  } | null;
  const capturedY = environment?.scrollY ?? scrolled;

  // Req 4.2: the thread page links to the workspace in Recreate_Mode.
  const context = await signedInContext(owner);
  await openShadowRoots(context);
  await useDemoProject(context, project.id);
  const dashboard = await context.newPage();
  await dashboard.setViewportSize({ width: 1600, height: 900 });
  await dashboard.goto(threadUrl(project.id, id));
  await dashboard.getByRole("link", { name: "Recreate", exact: true }).click();
  await expect(dashboard).toHaveURL(new RegExp(`/review\\?.*recreate=${id}`));

  // Req 4.4: the iframe has the captured viewport size.
  await expect(dashboard.getByTestId("recreate-size")).toHaveText(
    `Recreating at ${size.width} × ${size.height}`,
    { timeout: 20_000 },
  );
  const handle = await dashboard.locator('iframe[title^="Reviewed site for"]').elementHandle();
  const frame = await handle?.contentFrame();
  if (!frame) throw new Error("The Review_Workspace iframe has no content frame.");
  expect(await frame.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([
    size.width,
    size.height,
  ]);

  // Req 4.6: the framed page is scrolled to the captured position.
  await expect
    .poll(() => frame.evaluate(() => window.scrollY), { timeout: 10_000 })
    .toBe(capturedY);
});
