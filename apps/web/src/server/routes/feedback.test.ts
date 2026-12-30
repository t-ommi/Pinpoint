// Unit tests for the first Feedback endpoints and services/feedback.ts (Req 6.9, 7.9, 7.10, 14.7,
// 14.8, 17.1 to 17.3, 17.6, 17.7). Requests run through the real `defineRoute` pipeline with a
// real Review_Token; Memberships and Feedback come from in-memory stores.
import type { Anchor, EnvironmentSnapshot } from "@pinpoint/shared";
import { describe, expect, it } from "vitest";
import { memoryFeedbackItemReader, memoryFeedbackRepo } from "../../../test/helpers/feedback-repo";
import type { MembershipRow } from "../guard";
import type { RouteDeps } from "../http";
import { unlimitedRateLimiter } from "../../../test/helpers/rate-limiter";
import { issueReviewToken } from "../review-token";
import { encodeCursor } from "../cursor";
import {
  FEEDBACK_PAGE_SIZE,
  MAX_PAGE_FEEDBACK,
  createFeedback,
  listPageFeedback,
} from "../services/feedback";
import { feedbackCollectionRoutes, feedbackItemRoutes, meRoute } from "./feedback";

const secret = "feedback-test-secret";
const appUrl = "https://app.example.test";
const userId = "11111111-1111-4111-8111-111111111111";
const otherUser = "44444444-4444-4444-8444-444444444444";
const projectId = "22222222-2222-4222-8222-222222222222";
const site = "https://site.example.test";
const now = new Date("2026-01-01T00:00:00Z");

const anchor: Anchor = {
  version: 1,
  tagName: "button",
  selector: "#cta",
  stableAttributes: { id: "cta" },
  ariaLabel: null,
  textExcerpt: "Get started",
  relativeX: 0.5,
  relativeY: 0.25,
  viewportWidth: 1280,
  viewportHeight: 800,
};

const validBody = {
  pageUrl: `${site}/pricing?utm_source=x#top`,
  title: "  Button text clipped ",
  body: "The label is cut off.",
  category: "Bug",
  priority: "High" as const,
  anchor,
};

const environment: EnvironmentSnapshot = {
  version: 1,
  browserName: "Chrome",
  browserVersion: "126.0.0.0",
  osName: "Windows",
  osVersion: "10",
  userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0",
  viewportWidth: 1280,
  viewportHeight: 800,
  screenWidth: 1920,
  screenHeight: 1080,
  devicePixelRatio: 1.5,
  scrollX: 0,
  scrollY: 640,
  language: "en-GB",
  timeZone: "Europe/London",
  colorScheme: "dark",
  touchSupport: false,
};

function setup(role: MembershipRow["role"] | null = "REVIEWER") {
  let tick = 0;
  const repo = memoryFeedbackRepo(
    [
      {
        id: projectId,
        baseUrl: `${site}/`,
        allowedOrigins: [site, "https://staging.example.test"],
      },
    ],
    { [userId]: "Rita Reviewer" },
    () => new Date(now.getTime() + 1000 * tick++),
  );
  const deps: Partial<RouteDeps> = {
    rateLimit: unlimitedRateLimiter,
    now: () => now,
    appUrl: () => appUrl,
    reviewTokenSecret: () => secret,
    readProjectOrigins: async (pid) =>
      pid === projectId ? { baseUrl: `${site}/`, allowedOrigins: [site] } : null,
    readMembership: async (pid, uid) =>
      role !== null && pid === projectId && uid === userId
        ? { role, project: { id: projectId, archivedAt: null } }
        : null,
    readResource: async (pid, kind, id) =>
      kind === "feedback" && repo.feedback.some((f) => f.id === id && f.page.projectId === pid),
    readItem: memoryFeedbackItemReader(repo),
    logError: () => undefined,
  };
  return {
    repo,
    routes: feedbackCollectionRoutes(repo, deps, { cursorSecret: () => secret }),
    item: feedbackItemRoutes(repo, deps),
    me: meRoute(deps),
  };
}

const ctx = { params: Promise.resolve({ projectId }) };

async function headers(): Promise<Record<string, string>> {
  const { token } = await issueReviewToken(userId, projectId, now, { secret });
  return { authorization: `Bearer ${token}`, origin: site, "content-type": "application/json" };
}

async function post(handler: ReturnType<typeof setup>["routes"]["POST"], body: unknown) {
  const req = new Request(`${appUrl}/api/projects/${projectId}/feedback`, {
    method: "POST",
    headers: await headers(),
    body: JSON.stringify(body),
  });
  return handler(req, ctx);
}

async function get(handler: ReturnType<typeof setup>["routes"]["GET"], query: string) {
  const req = new Request(`${appUrl}/api/projects/${projectId}/feedback${query}`, {
    headers: await headers(),
  });
  return handler(req, ctx);
}

async function errorOf(res: Response) {
  return ((await res.json()) as { error: { code: string; fields?: string[] } }).error;
}

describe("POST /api/projects/:projectId/feedback", () => {
  it("creates Open Feedback on the canonical Page and returns 201 with the DTO", async () => {
    const { repo, routes } = setup();
    const res = await post(routes.POST, validBody);
    expect(res.status).toBe(201);
    expect(res.headers.get("access-control-allow-origin")).toBe(site);
    const dto = (await res.json()) as Record<string, unknown>;
    expect(dto).toMatchObject({
      projectId,
      canonicalUrl: `${site}/pricing`,
      authorId: userId,
      authorName: "Rita Reviewer",
      title: "Button text clipped",
      body: "The label is cut off.",
      category: "Bug",
      status: "Open",
      priority: "High",
      anchor,
      environment: null,
      pinNumber: 1,
      contentVersion: 1,
      editedAt: null,
      createdAt: now.toISOString(),
      resolvedAt: null,
    });
    expect(dto.id).toEqual(expect.any(String));
    expect(dto.pageId).toBe(repo.pages[0]?.id);
    expect(repo.pages).toHaveLength(1);
    expect(repo.feedback).toHaveLength(1);
  });

  it("stores the Environment_Snapshot and returns it (Req 2.3, 2.6)", async () => {
    const { repo, routes } = setup();
    const res = await post(routes.POST, { ...validBody, environment });
    expect(res.status).toBe(201);
    expect(((await res.json()) as { environment: unknown }).environment).toEqual(environment);
    expect(repo.feedback[0]?.environment).toEqual(environment);
  });

  it("writes Revision 1 with the original content and the author as editor (Req 12.1)", async () => {
    const { repo, routes } = setup();
    const dto = (await (await post(routes.POST, validBody)).json()) as { id: string };
    expect(repo.revisions).toEqual([
      {
        feedbackId: dto.id,
        version: 1,
        title: "Button text clipped",
        body: "The label is cut off.",
        category: "BUG",
        editorId: userId,
      },
    ]);
  });

  it("numbers Feedback per Page from 1 in creation order (Req 13.8)", async () => {
    const { routes } = setup();
    const pins: number[] = [];
    for (const pageUrl of [validBody.pageUrl, `${site}/other`, validBody.pageUrl]) {
      const res = await post(routes.POST, { ...validBody, pageUrl });
      pins.push(((await res.json()) as { pinNumber: number }).pinNumber);
    }
    expect(pins).toEqual([1, 1, 2]);
  });

  it.each([
    ["a missing priority", { priority: undefined }, ["priority"]],
    ["priority None", { priority: "None" }, ["priority"]],
    ["an unknown priority", { priority: "Critical" }, ["priority"]],
    ["an invalid environment", { environment: { ...environment, version: 2 } }, ["environment"]],
  ])("rejects %s with 400 naming the field and writes nothing", async (_name, patch, fields) => {
    const { repo, routes } = setup();
    const res = await post(routes.POST, { ...validBody, ...patch });
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toMatchObject({ code: "validation_failed", fields });
    expect(repo.transactions).toBe(0);
  });

  it("reuses one Page for URLs with the same Canonical_URL", async () => {
    const { repo, routes } = setup();
    await post(routes.POST, validBody);
    await post(routes.POST, { ...validBody, pageUrl: "HTTPS://SITE.example.test:443/pricing" });
    expect(repo.pages).toHaveLength(1);
    expect(repo.feedback).toHaveLength(2);
  });

  it("takes the author from the principal and ignores author fields in the body", async () => {
    const { repo, routes } = setup();
    const res = await post(routes.POST, {
      ...validBody,
      authorId: otherUser,
      author: { id: otherUser },
    });
    expect(res.status).toBe(201);
    expect(repo.created.map((r) => r.authorId)).toEqual([userId]);
    expect(Object.keys(repo.created[0] ?? {})).not.toContain("author");
  });

  it.each([
    ["an invalid page URL", { pageUrl: "ftp://site.example.test/" }, "invalid_page_url"],
    ["a relative page URL", { pageUrl: "/pricing" }, "invalid_page_url"],
    [
      "a disallowed page origin",
      { pageUrl: "https://evil.example.test/" },
      "page_origin_not_allowed",
    ],
    ["an invalid Anchor", { anchor: { ...anchor, relativeX: 2 } }, "invalid_anchor"],
    ["a missing Anchor", { anchor: undefined }, "validation_failed"],
    ["a non-object Anchor", { anchor: "#cta" }, "invalid_anchor"],
    ["an Anchor with version 2", { anchor: { ...anchor, version: 2 } }, "invalid_anchor"],
  ])("rejects %s with 400 and writes nothing", async (_name, patch, code) => {
    const { repo, routes } = setup();
    const res = await post(routes.POST, { ...validBody, ...patch });
    expect(res.status).toBe(400);
    expect((await errorOf(res)).code).toBe(code);
    expect(repo.transactions).toBe(0);
    expect(repo.pages).toHaveLength(0);
  });

  it("accepts a page on an Allowed_Origins entry", async () => {
    const { routes } = setup();
    const res = await post(routes.POST, {
      ...validBody,
      pageUrl: "https://staging.example.test/a",
    });
    expect(res.status).toBe(201);
  });

  it("rejects Zod failures with the invalid field names (Req 17.6)", async () => {
    const { repo, routes } = setup();
    const res = await post(routes.POST, { ...validBody, title: "   ", category: "Nope", extra: 1 });
    expect(res.status).toBe(400);
    const error = await errorOf(res);
    expect(error.code).toBe("validation_failed");
    expect(error.fields).toEqual(expect.arrayContaining(["title", "category", "extra"]));
    expect(repo.transactions).toBe(0);
  });

  it("returns 404 for a non-member and writes nothing", async () => {
    const { repo, routes } = setup(null);
    const res = await post(routes.POST, validBody);
    expect(res.status).toBe(404);
    expect(repo.transactions).toBe(0);
  });
});

describe("POST /api/projects/:projectId/feedback with Markup (annotation-tools Req 6, 16.14)", () => {
  const area = {
    version: 1,
    box: [0.1, 0.2, 0.5, 0.3],
    shape: [[0.1, 0.2, 0.6, 0.2, 0.6, 0.5, 0.1, 0.5]],
    arrows: [[0.15, 0.45, 0.4, 0.25]],
  };
  const group = {
    version: 1,
    items: [
      { anchor: { ...anchor, selector: "#a" }, area: null },
      { anchor: { ...anchor, selector: "#b" }, area },
    ],
  };

  it("stores and returns `area` and `group`", async () => {
    const { repo, routes } = setup();
    const res = await post(routes.POST, { ...validBody, area, group });
    expect(res.status).toBe(201);
    const dto = (await res.json()) as Record<string, unknown>;
    expect(dto).toMatchObject({ anchor, area, group, markupVersion: 1, markupEditedAt: null });
    expect(repo.created[0]).toMatchObject({ area, groupItems: group });
    expect(repo.feedback[0]).toMatchObject({ area, groupItems: group });
  });

  it("builds the mvp record when the request has neither field", async () => {
    const { repo, routes } = setup();
    const res = await post(routes.POST, validBody);
    expect(res.status).toBe(201);
    expect(Object.keys(repo.created[0] ?? {}).sort()).toEqual(
      [
        "anchor",
        "authorId",
        "body",
        "category",
        "environment",
        "pageId",
        "pinNumber",
        "priority",
        "resolvedAt",
        "status",
        "title",
      ].sort(),
    );
    expect(await res.json()).toMatchObject({ area: null, group: null });
  });

  it.each([
    ["a null Area", { area: null }, "invalid_area", "area"],
    ["an Area with version 2", { area: { ...area, version: 2 } }, "invalid_area", "area"],
    ["an empty Area", { area: { ...area, shape: [], arrows: [] } }, "invalid_area", "area"],
    ["an Area with an unknown key", { area: { ...area, color: "red" } }, "invalid_area", "area"],
    ["a null Group", { group: null }, "invalid_group", "group"],
    ["a Group with no items", { group: { version: 1, items: [] } }, "invalid_group", "group"],
    [
      "a Group item with an invalid Anchor",
      { group: { version: 1, items: [{ anchor: { ...anchor, relativeX: 2 }, area: null }] } },
      "invalid_group",
      "group",
    ],
    [
      "an invalid Group with a valid Area",
      { area, group: { version: 2, items: group.items } },
      "invalid_group",
      "group",
    ],
  ])("rejects %s with 400 and writes nothing", async (_name, patch, code, field) => {
    const { repo, routes } = setup();
    const res = await post(routes.POST, { ...validBody, ...patch });
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toMatchObject({ code, fields: [field] });
    expect(repo.transactions).toBe(0);
    expect(repo.created).toHaveLength(0);
  });

  it("checks the Anchor before the Area", async () => {
    const { routes } = setup();
    const res = await post(routes.POST, {
      ...validBody,
      anchor: { ...anchor, version: 2 },
      area: { version: 2 },
    });
    expect((await errorOf(res)).code).toBe("invalid_anchor");
  });
});

describe("createFeedback upsert race", () => {
  const actor = { userId, projectId, role: "Reviewer" as const };
  const input = { ...validBody, category: "Bug" as const };

  it("retries the transaction once after a unique violation", async () => {
    const { repo } = setup();
    repo.upsertFailures.push({ code: "P2002" });
    const dto = await createFeedback(repo, actor, input);
    expect(dto.status).toBe("Open");
    expect(repo.transactions).toBe(2);
    expect(repo.feedback).toHaveLength(1);
  });

  it("gives up after the second unique violation", async () => {
    const { repo } = setup();
    repo.upsertFailures.push({ code: "P2002" }, { code: "P2002" });
    await expect(createFeedback(repo, actor, input)).rejects.toMatchObject({ code: "P2002" });
    expect(repo.transactions).toBe(2);
    expect(repo.feedback).toHaveLength(0);
  });

  it("retries once after a Pin number unique violation and commits one Feedback", async () => {
    const { repo } = setup();
    repo.pinNumberFailures.push({ code: "P2002" });
    const dto = await createFeedback(repo, actor, input);
    expect(dto.pinNumber).toBe(1);
    expect(repo.transactions).toBe(2);
    expect(repo.feedback).toHaveLength(1);
    expect(repo.revisions).toHaveLength(1);
  });

  it("does not retry other errors", async () => {
    const { repo } = setup();
    repo.upsertFailures.push(new Error("boom"));
    await expect(createFeedback(repo, actor, input)).rejects.toThrow("boom");
    expect(repo.transactions).toBe(1);
  });
});

describe("GET /api/projects/:projectId/feedback?pageUrl=", () => {
  it("returns only the Page's Feedback in creation order", async () => {
    const { routes } = setup();
    await post(routes.POST, { ...validBody, title: "first" });
    await post(routes.POST, { ...validBody, pageUrl: `${site}/other`, title: "elsewhere" });
    await post(routes.POST, { ...validBody, title: "second" });
    const res = await get(routes.GET, `?pageUrl=${encodeURIComponent(`${site}/pricing#x`)}`);
    expect(res.status).toBe(200);
    const { items } = (await res.json()) as { items: { title: string }[] };
    expect(items.map((i) => i.title)).toEqual(["first", "second"]);
  });

  it("returns an empty list for an unknown Page and creates no Page", async () => {
    const { repo, routes } = setup();
    const res = await get(routes.GET, `?pageUrl=${encodeURIComponent(`${site}/nothing`)}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [] });
    expect(repo.pages).toHaveLength(0);
  });

  it("rejects an invalid pageUrl with 400 naming pageUrl", async () => {
    const { routes } = setup();
    const res = await get(routes.GET, "?pageUrl=not-a-url");
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toMatchObject({ code: "validation_failed", fields: ["pageUrl"] });
  });

  it(`caps the list at ${MAX_PAGE_FEEDBACK} items`, async () => {
    const { repo } = setup();
    const actor = { userId, projectId, role: "Reviewer" as const };
    for (let i = 0; i < MAX_PAGE_FEEDBACK + 3; i++) {
      await createFeedback(repo, actor, { ...validBody, category: "Other" });
    }
    const items = await listPageFeedback(repo, projectId, `${site}/pricing`, actor);
    expect(items).toHaveLength(MAX_PAGE_FEEDBACK);
  });
});

describe("GET /api/projects/:projectId/feedback (list mode)", () => {
  type Item = { id: string; title: string; createdAt: string; pageId: string };
  type Page = { items: Item[]; nextCursor?: string };
  const service = (repo: ReturnType<typeof setup>["repo"], uid: string, patch: object) =>
    createFeedback(repo, { userId: uid, projectId, role: "Reviewer" }, {
      ...validBody,
      ...patch,
    } as never);

  it("returns Feedback across Pages, newest first, with no cursor on the last page", async () => {
    const { repo, routes } = setup();
    await service(repo, userId, { title: "a" });
    await service(repo, userId, { title: "b", pageUrl: `${site}/other` });
    await service(repo, userId, { title: "c" });
    const res = await get(routes.GET, "");
    expect(res.status).toBe(200);
    const page = (await res.json()) as Page;
    expect(page.items.map((i) => i.title)).toEqual(["c", "b", "a"]);
    expect(page).not.toHaveProperty("nextCursor");
  });

  it(`pages by ${FEEDBACK_PAGE_SIZE} and follows the cursor to the end`, async () => {
    const { repo, routes } = setup();
    for (let i = 0; i < FEEDBACK_PAGE_SIZE + 5; i++) {
      await service(repo, userId, { title: `t${i}` });
    }
    const first = (await (await get(routes.GET, "")).json()) as Page;
    expect(first.items).toHaveLength(FEEDBACK_PAGE_SIZE);
    expect(first.nextCursor).toEqual(expect.any(String));
    const second = (await (
      await get(routes.GET, `?cursor=${encodeURIComponent(first.nextCursor ?? "")}`)
    ).json()) as Page;
    expect(second.items.map((i) => i.title)).toEqual(["t4", "t3", "t2", "t1", "t0"]);
    expect(second).not.toHaveProperty("nextCursor");
  });

  it("orders ties on creation time by ID descending", async () => {
    const { repo, routes } = setup();
    await service(repo, userId, { title: "x" });
    await service(repo, userId, { title: "y" });
    const same = new Date("2026-02-01T00:00:00Z");
    for (const row of repo.feedback) row.createdAt = same;
    const page = (await (await get(routes.GET, "")).json()) as Page;
    const ids = repo.feedback
      .map((f) => f.id)
      .sort()
      .reverse();
    expect(page.items.map((i) => i.id)).toEqual(ids);
  });

  it("applies status, category, authorId and pageId filters together", async () => {
    const { repo, routes } = setup();
    const hit = await service(repo, userId, { title: "hit", category: "Design" });
    await service(repo, userId, { title: "wrong category", category: "Bug" });
    await service(repo, otherUser, { title: "wrong author", category: "Design" });
    await service(repo, userId, {
      title: "wrong page",
      category: "Design",
      pageUrl: `${site}/other`,
    });
    const res = await get(
      routes.GET,
      `?status=Open&category=Design&authorId=${userId}&pageId=${hit.pageId}`,
    );
    expect(res.status).toBe(200);
    const page = (await res.json()) as Page;
    expect(page.items.map((i) => i.title)).toEqual(["hit"]);
    const none = (await (await get(routes.GET, "?status=Resolved")).json()) as Page;
    expect(none).toEqual({ items: [] });
  });

  it.each([
    ["a bad status", "?status=Done", ["status"]],
    ["a bad category", "?category=Nope", ["category"]],
    ["a non-UUID authorId", "?authorId=42", ["authorId"]],
    ["a non-UUID pageId", "?pageId=x", ["pageId"]],
    ["a repeated filter", "?status=Open&status=Resolved", ["status"]],
    ["a tampered cursor", "?cursor=abc.def", ["cursor"]],
  ])("rejects %s with 400 naming the parameter", async (_name, query, fields) => {
    const { routes } = setup();
    const res = await get(routes.GET, query);
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toMatchObject({ code: "validation_failed", fields });
  });

  it("rejects a cursor issued for another Project or with another key", async () => {
    const { routes } = setup();
    const position = { createdAt: now, id: userId };
    for (const cursor of [
      encodeCursor({ ...position, pid: otherUser }, { secret }),
      encodeCursor({ ...position, pid: projectId }, { secret: "other-secret" }),
    ]) {
      const res = await get(routes.GET, `?cursor=${encodeURIComponent(cursor)}`);
      expect(res.status).toBe(400);
      expect((await errorOf(res)).fields).toEqual(["cursor"]);
    }
  });

  it("returns the Not_Found_Response for a pageId of another Project", async () => {
    const { repo, routes } = setup();
    const foreign = "55555555-5555-4555-8555-555555555555";
    repo.pages.push({ id: foreign, projectId: otherUser, canonicalUrl: `${site}/` });
    const res = await get(routes.GET, `?pageId=${foreign}`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: { code: "not_found", message: "Not found" } });
  });
});

describe("GET /api/projects/:projectId/feedback/:feedbackId", () => {
  async function getItem(handler: ReturnType<typeof setup>["item"]["GET"], feedbackId: string) {
    const req = new Request(`${appUrl}/api/projects/${projectId}/feedback/${feedbackId}`, {
      headers: await headers(),
    });
    return handler(req, { params: Promise.resolve({ projectId, feedbackId }) });
  }

  it("returns the Feedback with author name and Reply count", async () => {
    const { repo, item } = setup();
    const created = await createFeedback(
      repo,
      { userId, projectId, role: "Reviewer" },
      {
        ...validBody,
        category: "Bug",
      },
    );
    repo.replyCounts[created.id] = 3;
    const res = await getItem(item.GET, created.id);
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe(site);
    expect(await res.json()).toEqual({ ...created, authorName: "Rita Reviewer", replyCount: 3 });
  });

  it("returns the Not_Found_Response for an unknown or foreign Feedback ID", async () => {
    const { repo, item } = setup();
    const created = await createFeedback(
      repo,
      { userId, projectId, role: "Reviewer" },
      {
        ...validBody,
        category: "Bug",
      },
    );
    const row = repo.feedback[0];
    if (row) row.page = { ...row.page, projectId: otherUser };
    for (const id of [created.id, "66666666-6666-4666-8666-666666666666"]) {
      const res = await getItem(item.GET, id);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: { code: "not_found", message: "Not found" } });
    }
  });
});

describe("GET /api/projects/:projectId/me", () => {
  it.each([
    ["OWNER", "Owner"],
    ["MEMBER", "Member"],
    ["REVIEWER", "Reviewer"],
  ] as const)("returns { role, userId } for a %s", async (dbRole, role) => {
    const { me } = setup(dbRole);
    const res = await me(
      new Request(`${appUrl}/api/projects/${projectId}/me`, { headers: await headers() }),
      ctx,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ role, userId });
  });

  it("returns 404 for a non-member", async () => {
    const { me } = setup(null);
    const res = await me(
      new Request(`${appUrl}/api/projects/${projectId}/me`, { headers: await headers() }),
      ctx,
    );
    expect(res.status).toBe(404);
  });
});
