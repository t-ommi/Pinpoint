// Compatibility with the previous Widget build (annotation-tools Req 14.5, 11.3, 15.11, 16.15).
// Area_Feedback (with an Arrow), Group_Feedback and ordinary element Feedback are seeded through
// the API, then the Demo_Site page is opened with the previous Widget build. That build reads
// only `anchor`, so each Feedback item must show exactly one element Pin: at the Reference_Anchor
// for Area_Feedback, at the Primary_Item for Group_Feedback, and the other Feedback unchanged.
//
// Where the previous build comes from. CI builds the Widget from LEGACY_WIDGET_REF in ci.yml (the
// last `main` commit before annotation-tools merged) and copies it to `apps/demo/legacy/dist/widget.js` (gitignored); the Demo_Site dev server serves it
// as `/legacy/widget.js`, and `?widgetSrc=/legacy/widget.js` puts it in the Widget_Snippet. The
// dev server also proxies `/api` to the Pinpoint_App, because that build calls the origin of its
// own `src`. Its sign-in popup (`/widget-auth`) is not proxied, so the Review_Token is stored in
// sessionStorage beforehand (`prepareDemo`).
//
// Running it locally. Without the file the test is skipped with a message; in CI it fails
// instead, so a broken build step cannot hide the scenario. To build the file locally, run the
// same steps as the CI job (bash):
//
//   base=66f70ff6f70abaffe5357d3e2a699b86368ae5a6   # LEGACY_WIDGET_REF in ci.yml
//   git worktree add --detach /tmp/legacy-widget "$base"
//   (cd /tmp/legacy-widget && pnpm install --frozen-lockfile && pnpm --filter @pinpoint/widget build)
//   mkdir -p apps/demo/legacy/dist
//   cp /tmp/legacy-widget/apps/widget/dist/widget.js apps/demo/legacy/dist/widget.js
//   git worktree remove --force /tmp/legacy-widget
//
// Deployed runs skip the test: the production Demo_Site never honors `widgetSrc`.
import { randomUUID } from "node:crypto";
import type { Anchor, FeedbackDTO } from "@pinpoint/shared";
import type { Locator, Page } from "@playwright/test";
import { e2eUrls } from "../playwright.config";
import { expect, expectStatus, test } from "./support/fixtures";
import type { SignedInUser } from "./support/fixtures";

const LEGACY_WIDGET_PATH = "/legacy/widget.js";

/**
 * The Demo_Site page that loads the previous build. The query is part of the Canonical_URL, so
 * the Feedback is seeded on this exact URL.
 */
const LEGACY_PAGE_URL = new URL(`/?widgetSrc=${LEGACY_WIDGET_PATH}`, e2eUrls.demoUrl).href;

const CTA = 'a[data-review-id="hero-cta"]';
const CONTACT_HEADING = "#contact-heading";
const featureHeading = (n: number) => `section.features article:nth-of-type(${n}) h2`;

const isLocal = (url: string) => ["localhost", "127.0.0.1"].includes(new URL(url).hostname);

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function anchorFor(selector: string, tagName: string, textExcerpt: string): Anchor {
  return {
    version: 1,
    tagName,
    selector,
    stableAttributes: {},
    ariaLabel: null,
    textExcerpt,
    relativeX: 0.5,
    relativeY: 0.5,
    viewportWidth: 1280,
    viewportHeight: 720,
  };
}

const CTA_ANCHOR: Anchor = {
  ...anchorFor(CTA, "a", "Meet the team"),
  stableAttributes: { "data-review-id": "hero-cta" },
};

/** A painted region with one Arrow, in Reference_Anchor fractions (Area v1). */
const AREA_WITH_ARROW = {
  version: 1,
  box: [0.1, 0.1, 0.8, 0.8],
  shape: [[0.1, 0.1, 0.9, 0.1, 0.9, 0.9, 0.1, 0.9]],
  arrows: [[0.2, 0.8, 0.8, 0.2]],
};

/** A painted region without Arrows. */
const AREA_SHAPE_ONLY = {
  version: 1,
  box: [0.2, 0.2, 0.6, 0.6],
  shape: [[0.2, 0.2, 0.8, 0.2, 0.8, 0.8, 0.2, 0.8]],
  arrows: [],
};

/**
 * `POST /api/projects/:projectId/feedback` with optional `area` and `group`, which the shared
 * `createFeedback` helper does not send.
 */
async function seedFeedback(
  user: SignedInUser,
  projectId: string,
  input: { title: string; anchor: Anchor; area?: unknown; group?: unknown },
): Promise<FeedbackDTO> {
  const path = `/api/projects/${projectId}/feedback`;
  const res = await user.api.request.post(path, {
    data: {
      pageUrl: LEGACY_PAGE_URL,
      body: "Created by the annotation tools compatibility acceptance test.",
      category: "Bug",
      // Required, never None (feedback-improvements Req 5.6).
      priority: "Medium",
      ...input,
    },
  });
  await expectStatus(res, 201, `POST ${path}`);
  return (await res.json()) as FeedbackDTO;
}

function pinFor(page: Page, title: string): Locator {
  return page
    .locator("pinpoint-root")
    .getByRole("button", { name: new RegExp(`^Pin \\d+: ${escapeRegExp(title)}, Open$`) });
}

/** True when the center of `pin` lies inside the border box of `selector`. */
async function pinInside(page: Page, pin: Locator, selector: string): Promise<boolean> {
  const [p, e] = await Promise.all([pin.boundingBox(), page.locator(selector).boundingBox()]);
  if (p === null || e === null) return false;
  const x = p.x + p.width / 2;
  const y = p.y + p.height / 2;
  return x >= e.x && x <= e.x + e.width && y >= e.y && y <= e.y + e.height;
}

test("the previous Widget build shows Area and Group Feedback as one element Pin each", async ({
  page,
  owner,
  createDemoProject,
  prepareDemo,
}) => {
  test.skip(
    !isLocal(e2eUrls.demoUrl),
    "Needs the Demo_Site dev server: production builds never honor widgetSrc.",
  );
  const legacy = await page.request.get(new URL(LEGACY_WIDGET_PATH, e2eUrls.demoUrl).href);
  if (!process.env.CI) {
    test.skip(
      legacy.status() === 404,
      `No previous Widget build at apps/demo/legacy/dist/widget.js. Build it from ` +
        `LEGACY_WIDGET_REF as described at the top of this file.`,
    );
  }
  expect(legacy.status(), `GET ${LEGACY_WIDGET_PATH}`).toBe(200);

  const project = await createDemoProject(owner);
  const suffix = randomUUID().slice(0, 8);
  const titles = {
    element: `Compat element ${suffix}`,
    area: `Compat area ${suffix}`,
    group: `Compat group ${suffix}`,
  };

  // Seeded in this order so the Group_Feedback is not the first Pin.
  await seedFeedback(owner, project.id, { title: titles.element, anchor: CTA_ANCHOR });
  const area = await seedFeedback(owner, project.id, {
    title: titles.area,
    anchor: anchorFor(CONTACT_HEADING, "h2", "Get in touch"),
    area: AREA_WITH_ARROW,
  });
  const group = await seedFeedback(owner, project.id, {
    title: titles.group,
    anchor: anchorFor(featureHeading(1), "h2", "Strategy"),
    area: AREA_SHAPE_ONLY,
    group: {
      version: 1,
      items: [
        { anchor: anchorFor(featureHeading(2), "h2", "Design"), area: null },
        { anchor: anchorFor(featureHeading(3), "h2", "Build"), area: AREA_SHAPE_ONLY },
      ],
    },
  });
  // The API stored the Markup, so the previous build really receives the new fields.
  expect(area.area).not.toBeNull();
  expect(group.area).not.toBeNull();
  expect(group.group).not.toBeNull();

  const pageErrors: Error[] = [];
  page.on("pageerror", (error) => pageErrors.push(error));
  await prepareDemo(page, owner, project.id);
  const loaded = page.waitForResponse((r) => new URL(r.url()).pathname === LEGACY_WIDGET_PATH);
  // Registered before the navigation: a signed-in Widget lists the Page's Feedback as soon as it
  // loads, before Review_Mode starts, so waiting after the launcher click misses the request.
  const listed = page.waitForResponse(
    (r) =>
      r.request().method() === "GET" &&
      new URL(r.url()).pathname === `/api/projects/${project.id}/feedback`,
  );
  await page.goto(LEGACY_PAGE_URL);
  expect((await loaded).status()).toBe(200);
  expect(page.url()).toBe(LEGACY_PAGE_URL);
  // Only the previous build is on the page.
  await expect(page.locator("script[data-project-id]")).toHaveAttribute("src", LEGACY_WIDGET_PATH);

  const launcher = page.locator("pinpoint-launcher").getByRole("button");
  await expect(launcher).toHaveText("Start review");
  await launcher.click();
  await expect(launcher).toHaveText("Stop review");
  expect((await listed).status()).toBe(200);

  // One Pin per Feedback item: none for the Group_Items after the Primary_Item.
  const pins = page.locator("pinpoint-root").getByRole("button", { name: /^Pin \d+: / });
  await expect(pins).toHaveCount(3);

  const expected: [title: string, selector: string][] = [
    [titles.element, CTA],
    [titles.area, CONTACT_HEADING],
    [titles.group, featureHeading(1)],
  ];
  for (const [title, selector] of expected) {
    const pin = pinFor(page, title);
    await expect(pin).toBeVisible();
    await expect.poll(() => pinInside(page, pin, selector), { message: title }).toBe(true);
  }
  // The other Group_Items have no Pin.
  for (const n of [2, 3]) {
    const heading = featureHeading(n);
    for (const [title] of expected) {
      expect(await pinInside(page, pinFor(page, title), heading)).toBe(false);
    }
  }

  expect(pageErrors.map((e) => e.message)).toEqual([]);
});
