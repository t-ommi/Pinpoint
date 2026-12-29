// Widget slice (Req 34.3, 34.4): with a dev Review_Token in sessionStorage, Review_Mode on the
// Demo_Site, a click on the hero CTA opens the Composer, the Feedback is saved, and after a
// reload its Pin is rendered inside the CTA rectangle.
//
// The widget renders into closed shadow roots, which Playwright cannot pierce; `openShadowRoots`
// makes them open in this test only. Production code is unchanged.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { e2eUrls } from "../playwright.config";
import { demoSnippetProjectId, openShadowRoots, storeReviewToken } from "./support/browser";
import { mintDevReviewToken } from "./support/review-token";

const CTA = 'a[data-review-id="hero-cta"]';

async function demoProjectId(page: Page): Promise<string> {
  return demoSnippetProjectId(await (await page.request.get(e2eUrls.demoUrl)).text());
}

async function rect(locator: Locator) {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("Element has no bounding box.");
  return box;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const isLocal = (url: string) => ["localhost", "127.0.0.1"].includes(new URL(url).hostname);

test("Feedback on the hero CTA is saved and its Pin is inside the CTA after reload", async ({
  page,
}) => {
  // The dev token minter needs AUTH_SECRET, DATABASE_URL and the seeded Owner of the Demo_Site
  // Project, which exist only locally. core-review-flow.spec.ts covers this flow on deployments.
  test.skip(
    !isLocal(e2eUrls.appUrl),
    "Local only: mints a dev Review_Token with the database credentials.",
  );
  const projectId = await demoProjectId(page);
  const token = await mintDevReviewToken(projectId);

  await openShadowRoots(page);
  await storeReviewToken(page, projectId, token);

  await page.goto(e2eUrls.demoUrl);
  const pageUrl = page.url();
  const launcher = page.locator("pinpoint-launcher").getByRole("button");
  await expect(launcher).toHaveText("Start review");
  await launcher.click();
  await expect(launcher).toHaveText("Stop review");

  const cta = page.locator(CTA);
  await cta.click();
  expect(page.url()).toBe(pageUrl);
  await expect(page.locator("#click-log")).toBeEmpty();

  const composer = page.locator("pinpoint-root").getByRole("dialog", { name: "New feedback" });
  await expect(composer).toBeVisible();
  const title = `E2E slice ${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await composer
    .getByLabel("Feedback", { exact: true })
    .fill(`${title}\nCreated by the widget slice end-to-end test.`);
  await composer.getByLabel("Priority").selectOption("Low");

  const created = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" && r.url().endsWith(`/api/projects/${projectId}/feedback`),
  );
  await composer.getByRole("button", { name: "Add feedback" }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  const body = (await response.json()) as {
    data?: { title?: string; anchor?: { selector?: string } };
    title?: string;
    anchor?: { selector?: string };
  };
  const feedback = body.data ?? body;
  expect(feedback.title).toBe(title);
  await expect(composer).toBeHidden();

  // The saved Anchor selector resolves to the CTA.
  const selector = feedback.anchor?.selector ?? "";
  expect(selector).not.toBe("");
  expect(
    await page.evaluate(
      ({ selector, cta }) => document.querySelector(selector) === document.querySelector(cta),
      { selector, cta: CTA },
    ),
  ).toBe(true);

  await page.reload();
  const pin = page
    .locator("pinpoint-root")
    .getByRole("button", { name: new RegExp(`^Pin \\d+: ${escapeRegExp(title)}, Open, Priority Low$`) });
  await expect(pin).toBeVisible();

  await expect
    .poll(async () => {
      const [p, c] = await Promise.all([rect(pin), rect(cta)]);
      const x = p.x + p.width / 2;
      const y = p.y + p.height / 2;
      return x >= c.x && x <= c.x + c.width && y >= c.y && y <= c.y + c.height;
    })
    .toBe(true);
});
