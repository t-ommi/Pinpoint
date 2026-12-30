// Collaboration and access control (Req 34.6 to 34.10): an invited Member reads and replies to
// a thread, an Owner resolves Feedback, non-members and mixed IDs get the Not_Found_Response, a
// Reviewer is refused Status changes and Invites, and Feedback whose element was removed stays
// readable as Unlocated_Feedback and can be reattached.
//
// Every test registers its own Users (fixtures.ts), so runs never share data and stay under the
// per-User write limit.
import { randomUUID } from "node:crypto";
import { STATUSES, type Anchor, type FeedbackDTO } from "@pinpoint/shared";
import type { APIResponse, Locator, Page } from "@playwright/test";
import { e2eUrls } from "../playwright.config";
import { expect, test } from "./support/fixtures";
import type { ApiClient, SignedInUser } from "./support/fixtures";

const CTA = 'a[data-review-id="hero-cta"]';
/** The Demo_Site hero heading, the element Feedback is reattached to (Req 34.10). */
const HERO_HEADING = ".hero h1";
/** The fixed Not_Found_Response body (Req 6.7). */
const NOT_FOUND = { error: { code: "not_found", message: "Not found" } };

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

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const shortId = () => randomUUID().slice(0, 8);

/** Feedback on the hero CTA of the Demo_Site home page, created with `user`'s Session. */
function createCtaFeedback(user: SignedInUser, projectId: string, label: string) {
  return user.api.createFeedback(projectId, {
    pageUrl: new URL("/", e2eUrls.demoUrl).href,
    title: `${label} ${shortId()}`,
    body: `${label}: the hero call-to-action needs a clearer label.`,
    category: "Content",
    anchor: CTA_ANCHOR,
  });
}

const pinFor = (page: Page, title: string) =>
  page
    .locator("pinpoint-root")
    .getByRole("button", { name: new RegExp(`^Pin \\d+: ${escapeRegExp(title)}, `) });

async function rect(locator: Locator) {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("Element has no bounding box.");
  return box;
}

/** True when the center of `pin` lies inside `target`'s bounding rectangle. */
async function pinInside(pin: Locator, target: Locator): Promise<boolean> {
  const [p, t] = await Promise.all([rect(pin), rect(target)]);
  const x = p.x + p.width / 2;
  const y = p.y + p.height / 2;
  return x >= t.x && x <= t.x + t.width && y >= t.y && y <= t.y + t.height;
}

/** Asserts a Not_Found_Response and returns its body text for byte comparison. */
async function notFoundBody(res: APIResponse, label: string): Promise<string> {
  expect(res.status(), label).toBe(404);
  const text = await res.text();
  expect(JSON.parse(text), label).toEqual(NOT_FOUND);
  return text;
}

test("an invited Member accepts the Invite, reads the thread and adds a Reply", async ({
  owner,
  newUser,
  createDemoProject,
  signedInPage,
}) => {
  const project = await createDemoProject(owner);
  const feedback = await createCtaFeedback(owner, project.id, "Thread");

  // The Owner invites a second User with the Member Role.
  const member = await newUser("member");
  const invite = await owner.api.createInvite(project.id, {
    email: member.account.email,
    role: "Member",
  });

  // The Member opens the Invite_Link and accepts it; the Project opens.
  const page = await signedInPage(member);
  await page.goto(invite.inviteLink);
  await page.getByRole("button", { name: "Accept invite" }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}$`));

  // From the Project, the Feedback list, then the thread with its title and body.
  await page.getByRole("link", { name: "View feedback" }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/feedback$`));
  await page.getByRole("link", { name: feedback.title }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/feedback/${feedback.id}$`));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(feedback.title);
  await expect(page.getByText(feedback.body, { exact: true })).toBeVisible();

  // The Member adds a Reply; it is shown with the Member's name as author.
  const replyBody = `Member reply ${shortId()}`;
  await page.getByLabel("Reply", { exact: true }).fill(replyBody);
  const posted = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith(`/feedback/${feedback.id}/replies`),
  );
  await page.getByRole("button", { name: "Post reply" }).click();
  expect((await posted).status()).toBe(201);
  const shown = page.getByRole("listitem").filter({ hasText: replyBody });
  await expect(shown).toHaveCount(1);
  await expect(shown).toContainText(member.account.name);
  await expect(page.getByLabel("Reply", { exact: true })).toHaveValue("");

  // The Reply is stored with the Member as author and survives a reload.
  const replies = await owner.api.listReplies(project.id, feedback.id);
  expect(replies.map((r) => [r.authorId, r.authorName, r.body])).toEqual([
    [member.account.id, member.account.name, replyBody],
  ]);
  await page.reload();
  await expect(page.getByRole("listitem").filter({ hasText: replyBody })).toContainText(
    member.account.name,
  );
});

test("an Owner resolves Feedback and the Status and resolved timestamp persist after reload", async ({
  owner,
  createDemoProject,
  signedInPage,
}) => {
  const project = await createDemoProject(owner);
  const feedback = await createCtaFeedback(owner, project.id, "Resolve");
  expect(feedback.status).toBe("Open");
  expect(feedback.resolvedAt).toBeNull();

  const page = await signedInPage(owner);
  await page.goto(`/projects/${project.id}/feedback/${feedback.id}`);
  const status = page.getByLabel("Status", { exact: true });
  await expect(status).toHaveValue("Open");

  const patched = page.waitForResponse(
    (r) => r.request().method() === "PATCH" && r.url().endsWith(`/feedback/${feedback.id}`),
  );
  await status.selectOption("Resolved");
  const response = await patched;
  expect(response.status()).toBe(200);
  const saved = (await response.json()) as FeedbackDTO;
  expect(saved.status).toBe("Resolved");
  expect(saved.resolvedAt).not.toBeNull();

  // After a reload the thread still shows Resolved, and the stored Feedback has the timestamp.
  await page.reload();
  await expect(page.getByLabel("Status", { exact: true })).toHaveValue("Resolved");
  const stored = await owner.api.getFeedback(project.id, feedback.id);
  expect(stored.status).toBe("Resolved");
  expect(stored.resolvedAt).toBe(saved.resolvedAt);
  expect(Number.isNaN(Date.parse(stored.resolvedAt ?? ""))).toBe(false);
});

test("non-members and mixed Project and Feedback IDs get the Not_Found_Response", async ({
  owner,
  newUser,
  createDemoProject,
  signedInPage,
}) => {
  // Project B with Feedback and a Reply, owned by `owner`.
  const projectB = await createDemoProject(owner, "project B");
  const feedbackB = await createCtaFeedback(owner, projectB.id, "Private");
  await owner.api.createReply(projectB.id, feedbackB.id, "A Reply in Project B.");

  // An outsider who owns Project A and is not a Member_Of_Project of B.
  const outsider = await newUser("outsider");
  const projectA = await createDemoProject(outsider, "project A");
  const api: ApiClient = outsider.api;
  const request = api.request;

  // The reference: a Project ID that does not exist.
  const unknown = randomUUID();
  const reference = await notFoundBody(
    await request.get(`/api/projects/${unknown}/feedback`),
    "unknown Project",
  );
  const unknownFeedback = await notFoundBody(
    await request.get(`/api/projects/${unknown}/feedback/${feedbackB.id}`),
    "unknown Project, Feedback of B",
  );
  expect(unknownFeedback).toBe(reference);

  const b = `/api/projects/${projectB.id}`;
  const a = `/api/projects/${projectA.id}`;
  const cases: [string, () => Promise<APIResponse>][] = [
    // Project B's settings (the API has no settings read; the Dashboard page is checked below).
    [
      "PATCH project B settings",
      () =>
        request.patch(b, {
          data: {
            name: projectB.name,
            baseUrl: projectB.baseUrl,
            allowedOrigins: projectB.allowedOrigins,
          },
        }),
    ],
    ["GET project B memberships", () => request.get(`${b}/memberships`)],
    ["GET project B invites", () => request.get(`${b}/invites`)],
    // Project B's Feedback and Replies.
    ["GET project B feedback list", () => request.get(`${b}/feedback`)],
    [
      "GET project B feedback by page",
      () => request.get(`${b}/feedback`, { params: { pageUrl: feedbackB.canonicalUrl } }),
    ],
    ["GET project B feedback", () => request.get(`${b}/feedback/${feedbackB.id}`)],
    ["GET project B replies", () => request.get(`${b}/feedback/${feedbackB.id}/replies`)],
    // Project A (the outsider's) combined with Feedback of Project B.
    ["GET A/feedback of B", () => request.get(`${a}/feedback/${feedbackB.id}`)],
    ["GET A/replies of B", () => request.get(`${a}/feedback/${feedbackB.id}/replies`)],
    ["PATCH A/feedback of B", () => api.patchFeedbackStatus(projectA.id, feedbackB.id, "Resolved")],
    [
      "POST A/replies of B",
      () => request.post(`${a}/feedback/${feedbackB.id}/replies`, { data: { body: "Hi" } }),
    ],
  ];
  for (const [label, send] of cases) {
    expect(await notFoundBody(await send(), label), label).toBe(reference);
  }

  // The Dashboard pages of Project B answer like an unknown Project.
  const page = await signedInPage(outsider);
  for (const path of [`/projects/${projectB.id}/settings`, `/projects/${unknown}/settings`]) {
    const res = await page.goto(path);
    expect(res?.status(), path).toBe(404);
  }

  // Nothing in Project B changed.
  const after = await owner.api.getFeedback(projectB.id, feedbackB.id);
  expect(after.status).toBe("Open");
  expect(after.resolvedAt).toBeNull();
  expect((await owner.api.listReplies(projectB.id, feedbackB.id)).map((r) => r.body)).toEqual([
    "A Reply in Project B.",
  ]);
});

test("a Reviewer gets 403 for a Status change and for creating an Invite, with no change", async ({
  owner,
  createDemoProject,
  addMember,
  uniqueEmail,
}) => {
  const project = await createDemoProject(owner);
  const feedback = await createCtaFeedback(owner, project.id, "Reviewer");
  const reviewer = await addMember(owner, project.id, "Reviewer");
  await owner.api.createInvite(project.id, { email: uniqueEmail("pending"), role: "Member" });

  const feedbackBefore = await owner.api.getFeedback(project.id, feedback.id);
  const invitesBefore = await owner.api.listInvites(project.id);
  expect(invitesBefore).toHaveLength(1);

  // Status change: 403, Feedback unchanged.
  for (const status of STATUSES.filter((s) => s !== "Open")) {
    const res = await reviewer.api.patchFeedbackStatus(project.id, feedback.id, status);
    expect(res.status(), status).toBe(403);
    expect(await owner.api.getFeedback(project.id, feedback.id)).toEqual(feedbackBefore);
  }

  // Invite creation: 403, Invite list unchanged.
  const res = await reviewer.api.request.post(`/api/projects/${project.id}/invites`, {
    data: { email: uniqueEmail("by-reviewer"), role: "Member" },
  });
  expect(res.status()).toBe(403);
  expect(await owner.api.listInvites(project.id)).toEqual(invitesBefore);
});

test("Feedback whose element is removed is Unlocated, readable, and keeps its Pin once reattached", async ({
  page,
  owner,
  createDemoProject,
  prepareDemo,
}) => {
  const project = await createDemoProject(owner);
  await prepareDemo(page, owner, project.id);
  await page.goto(e2eUrls.demoUrl);

  // Feedback on the hero CTA through the Composer, plus a Reply.
  const launcher = page.locator("pinpoint-launcher").getByRole("button");
  await expect(launcher).toHaveText("Start review");
  await launcher.click();
  await expect(launcher).toHaveText("Stop review");
  await page.locator(CTA).click();
  const composer = page.locator("pinpoint-root").getByRole("dialog", { name: "New feedback" });
  await expect(composer).toBeVisible();
  const title = `Unlocated ${shortId()}`;
  const body = "Feedback on the hero CTA, which is about to be removed.";
  await composer.getByLabel("Feedback", { exact: true }).fill(`${title}\n${body}`);
  await composer.getByLabel("Priority").selectOption("Low");
  const created = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" && r.url().endsWith(`/api/projects/${project.id}/feedback`),
  );
  await composer.getByRole("button", { name: "Add feedback" }).click();
  const createdRes = await created;
  expect(createdRes.status()).toBe(201);
  const { id: feedbackId } = (await createdRes.json()) as FeedbackDTO;
  await expect(composer).toBeHidden();
  await launcher.click();
  await expect(launcher).toHaveText("Start review");
  const replyBody = `Reply on removed element ${shortId()}`;
  await owner.api.createReply(project.id, feedbackId, replyBody);

  const pin = pinFor(page, title);
  await expect(pin).toBeVisible();

  // The CTA is removed from the page DOM: no Pin, and the panel lists it as Unlocated.
  const removed = await page.evaluate(() =>
    (window as { __demo?: { removeCta(): boolean } }).__demo?.removeCta(),
  );
  expect(removed).toBe(true);
  await expect(page.locator(CTA)).toHaveCount(0);
  await expect(pin).toHaveCount(0);

  const panel = page.locator("pinpoint-root").getByRole("region", { name: "Pinpoint feedback" });
  await panel.getByRole("button", { name: /^Feedback/ }).click();
  const item = panel.getByRole("button", { name: new RegExp(escapeRegExp(title)) });
  await expect(item).toContainText("Unlocated");
  await item.click();

  // The thread stays readable: title, body and the Reply.
  await expect(panel.getByRole("heading", { name: title })).toBeVisible();
  await expect(panel.getByText(body, { exact: true })).toBeVisible();
  await expect(panel.getByText(replyBody, { exact: true })).toBeVisible();
  const unlocatedBadge = panel.getByText("Unlocated", { exact: true }).filter({ visible: true });
  await expect(unlocatedBadge).toHaveCount(1);

  // Reattach to the hero heading.
  await panel.getByRole("button", { name: "Reattach to an element" }).click();
  const patched = page.waitForResponse(
    (r) => r.request().method() === "PATCH" && r.url().endsWith(`/feedback/${feedbackId}`),
  );
  const heading = page.locator(HERO_HEADING);
  await heading.click();
  expect((await patched).status()).toBe(200);
  await expect(pin).toBeVisible();
  await expect.poll(() => pinInside(pin, heading)).toBe(true);
  await expect(unlocatedBadge).toHaveCount(0);

  // The stored Anchor now points at the heading.
  const stored = await owner.api.getFeedback(project.id, feedbackId);
  const selector = (stored.anchor as { selector?: unknown } | null)?.selector;
  expect(typeof selector).toBe("string");
  expect(
    await page.evaluate(
      ({ selector, heading }) =>
        document.querySelector(selector) === document.querySelector(heading),
      { selector: selector as string, heading: HERO_HEADING },
    ),
  ).toBe(true);
  expect(stored).toMatchObject({ title, body, status: "Open" });

  // After a reload (the CTA is back) the Pin is still on the heading.
  await page.reload();
  await expect(page.locator(CTA)).toHaveCount(1);
  const reloadedPin = pinFor(page, title);
  await expect(reloadedPin).toBeVisible();
  await expect.poll(() => pinInside(reloadedPin, page.locator(HERO_HEADING))).toBe(true);
});
