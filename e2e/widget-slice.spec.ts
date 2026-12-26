// Widget slice (Req 34.3, 34.4): with a dev Review_Token in sessionStorage, Review_Mode on the
// Demo_Site, a click on the hero CTA opens the Composer, the Feedback is saved, and after a
// reload its Pin is rendered inside the CTA rectangle.
//
// The widget renders into closed shadow roots, which Playwright cannot pierce. Only in this
// test, an init script makes `attachShadow` create open roots; production code is unchanged.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { e2eUrls } from "../playwright.config";
import { mintDevReviewToken, tokenStorageKey } from "./support/review-token";

const CTA = 'a[data-review-id="hero-cta"]';

async function demoProjectId(page: Page): Promise<string> {
  const html = await (await page.request.get(e2eUrls.demoUrl)).text();
  const match = /data-project-id="([^"]+)"/.exec(html);
  if (!match?.[1]) throw new Error("The Demo_Site page has no Widget_Snippet; check its env.");
  return match[1];
}

async function rect(locator: Locator) {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("Element has no bounding box.");
  return box;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test("Feedback on the hero CTA is saved and its Pin is inside the CTA after reload", async ({
  page,
}) => {
  const projectId = await demoProjectId(page);
  const token = await mintDevReviewToken(projectId);

  await page.addInitScript(
    ({ key, value }) => {
      const attach = Element.prototype.attachShadow;
      Element.prototype.attachShadow = function (init: ShadowRootInit) {
        return attach.call(this, { ...init, mode: "open" });
      };
      window.sessionStorage.setItem(key, value);
    },
    { key: tokenStorageKey(projectId), value: token },
  );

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
  await composer.getByLabel("Title").fill(title);
  await composer.getByLabel("Description").fill("Created by the widget slice end-to-end test.");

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
    .getByRole("button", { name: new RegExp(`^Pin \\d+: ${escapeRegExp(title)}, Open$`) });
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
