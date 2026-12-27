// Playwright fixtures for the Acceptance_Suite (Req 34.14, 34.15). Specs import `test` and
// `expect` from here instead of from @playwright/test.
//
// Run-unique data (Req 34.15). Every User and Project gets a run ID suffix: `E2E_RUN_ID` when
// set, otherwise a base-36 timestamp plus random characters, plus the worker index. Each
// `uniqueEmail` and `uniqueName` call also adds a per-worker sequence number, so repeated runs
// against the same deployment never collide and need no cleanup. Emails use `example.com`,
// which never receives mail.
//
// Fresh Users per test. The API allows 30 rate-limited writes per 60 s per User (Req 31), so
// every test registers its own Users through `newUser` (or the `owner` fixture) rather than
// sharing accounts across tests. Passwords are random per User and never printed.
//
// How the suite reaches the Demo_Site. The Demo_Site is built with one fixed
// `VITE_PINPOINT_PROJECT_ID`, which belongs to an account the suite does not own in production.
// Instead of sharing that Project (which would need Owner credentials in CI and would collect
// Feedback from every run), each test creates its own Project with the Demo_Site URL as its
// Base_URL and the Demo_Site origin in Allowed_Origins (`createDemoProject`), and
// `useDemoProject` rewrites the `data-project-id` attribute of the Demo_Site's Widget_Snippet in
// the browser to that Project's ID. The Demo_Site page, `widget.js`, CORS and the API are the
// real deployed ones; only the attribute value differs. So no extra environment variables or
// credentials are needed: the suite reads only `E2E_APP_URL` and `E2E_DEMO_URL`
// (playwright.config.ts), and runs the same way locally and against the deployment
// (Req 34.13).
import { randomBytes, randomUUID } from "node:crypto";
import { test as base, expect } from "@playwright/test";
import type { BrowserContext, Page } from "@playwright/test";
import type { Role } from "@pinpoint/shared";
import { e2eUrls } from "../../playwright.config";
import { ApiClient } from "./api";
import type { Account, ProjectDTO } from "./api";
import { openShadowRoots, storeReviewToken, useDemoProject } from "./browser";

export { expect };
export * from "./api";
export * from "./browser";

/** A registered User and an API client holding that User's Session. */
export type SignedInUser = { account: Account; api: ApiClient };

export type AcceptanceFixtures = {
  /** `run-<label>-<runId>-<n>@example.com`, lowercase, unique in this run. */
  uniqueEmail: (label: string) => string;
  /** `E2E <label> <runId>-<n>`, unique in this run, at most 100 characters. */
  uniqueName: (label: string) => string;
  /** Registers a new User through the API; it is signed in on return. */
  newUser: (label?: string) => Promise<SignedInUser>;
  /** A fresh User for this test, created on first use. */
  owner: SignedInUser;
  /** A browser context carrying `user`'s Session cookie, closed after the test. */
  signedInContext: (user: SignedInUser) => Promise<BrowserContext>;
  /** A page in `signedInContext(user)`. */
  signedInPage: (user: SignedInUser) => Promise<Page>;
  /** Creates a Project owned by `owner` for the Demo_Site (Base_URL and Allowed_Origins). */
  createDemoProject: (owner: SignedInUser, label?: string) => Promise<ProjectDTO>;
  /** Registers a new User, invites them with `role` and accepts the Invite. */
  addMember: (
    owner: SignedInUser,
    projectId: string,
    role: Exclude<Role, "Owner">,
  ) => Promise<SignedInUser>;
  /**
   * Prepares `target` for the Widget on the Demo_Site: open shadow roots, the Widget_Snippet
   * pointing at `projectId`, and a Review_Token for `user` in sessionStorage.
   */
  prepareDemo: (
    target: Page | BrowserContext,
    user: SignedInUser,
    projectId: string,
  ) => Promise<void>;
};

export type AcceptanceWorkerFixtures = {
  /** Suffix shared by every User and Project this worker creates. */
  runId: string;
};

const RUN_BASE =
  process.env.E2E_RUN_ID?.trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "") || `${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;

let sequence = 0;

const slug = (label: string) =>
  label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24) || "user";

export const test = base.extend<AcceptanceFixtures, AcceptanceWorkerFixtures>({
  runId: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use, workerInfo) => {
      await use(`${RUN_BASE}w${workerInfo.workerIndex}`);
    },
    { scope: "worker" },
  ],

  uniqueEmail: async ({ runId }, use) => {
    await use((label) => `run-${slug(label)}-${runId}-${++sequence}@example.com`);
  },

  uniqueName: async ({ runId }, use) => {
    await use((label) => `E2E ${label.trim().slice(0, 40)} ${runId}-${++sequence}`);
  },

  newUser: async ({ uniqueEmail, uniqueName }, use) => {
    const clients: ApiClient[] = [];
    await use(async (label = "user") => {
      const { api, account } = await ApiClient.register({
        name: uniqueName(label),
        email: uniqueEmail(label),
        password: `E2e-${randomUUID()}`,
      });
      clients.push(api);
      return { api, account };
    });
    await Promise.all(clients.map((c) => c.dispose()));
  },

  owner: async ({ newUser }, use) => {
    await use(await newUser("owner"));
  },

  signedInContext: async ({ browser }, use) => {
    const contexts: BrowserContext[] = [];
    await use(async (user) => {
      const context = await browser.newContext({
        baseURL: e2eUrls.appUrl,
        storageState: await user.api.storageState(),
      });
      contexts.push(context);
      return context;
    });
    await Promise.all(contexts.map((c) => c.close()));
  },

  signedInPage: async ({ signedInContext }, use) => {
    await use(async (user) => (await signedInContext(user)).newPage());
  },

  createDemoProject: async ({ uniqueName }, use) => {
    await use(async (owner, label = "project") => {
      const created = await owner.api.createProject({
        name: uniqueName(label),
        baseUrl: e2eUrls.demoUrl,
      });
      return owner.api.updateProject(created.id, {
        name: created.name,
        baseUrl: created.baseUrl,
        allowedOrigins: [new URL(e2eUrls.demoUrl).origin],
      });
    });
  },

  addMember: async ({ newUser }, use) => {
    await use(async (owner, projectId, role) => {
      const member = await newUser(role.toLowerCase());
      const invite = await owner.api.createInvite(projectId, { email: member.account.email, role });
      await member.api.acceptInvite(invite.inviteLink);
      return member;
    });
  },

  // eslint-disable-next-line no-empty-pattern
  prepareDemo: async ({}, use) => {
    await use(async (target, user, projectId) => {
      const { reviewToken } = await user.api.reviewToken(projectId);
      await openShadowRoots(target);
      await useDemoProject(target, projectId);
      await storeReviewToken(target, projectId, reviewToken);
    });
  },
});
