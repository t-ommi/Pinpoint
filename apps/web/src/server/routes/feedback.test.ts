// Unit tests for the first Feedback endpoints and services/feedback.ts (Req 6.9, 7.9, 7.10, 14.7,
// 14.8, 17.1 to 17.3, 17.6, 17.7). Requests run through the real `defineRoute` pipeline with a
// real Review_Token; Memberships and Feedback come from in-memory stores.
import type { Anchor } from "@pinpoint/shared";
import { describe, expect, it } from "vitest";
import { memoryFeedbackRepo } from "../../../test/helpers/feedback-repo";
import type { MembershipRow } from "../guard";
import type { RouteDeps } from "../http";
import { issueReviewToken } from "../review-token";
import { MAX_PAGE_FEEDBACK, createFeedback, listPageFeedback } from "../services/feedback";
import { feedbackCollectionRoutes, meRoute } from "./feedback";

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
  anchor,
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
    now: () => now,
    appUrl: () => appUrl,
    reviewTokenSecret: () => secret,
    readProjectOrigins: async (pid) =>
      pid === projectId ? { baseUrl: `${site}/`, allowedOrigins: [site] } : null,
    readMembership: async (pid, uid) =>
      role !== null && pid === projectId && uid === userId
        ? { role, project: { id: projectId, archivedAt: null } }
        : null,
    logError: () => undefined,
  };
  return { repo, routes: feedbackCollectionRoutes(repo, deps), me: meRoute(deps) };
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
      anchor,
      createdAt: now.toISOString(),
      resolvedAt: null,
    });
    expect(dto.id).toEqual(expect.any(String));
    expect(dto.pageId).toBe(repo.pages[0]?.id);
    expect(repo.pages).toHaveLength(1);
    expect(repo.feedback).toHaveLength(1);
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

describe("createFeedback upsert race", () => {
  const actor = { userId, projectId };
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

  it.each([
    ["an invalid pageUrl", "?pageUrl=not-a-url"],
    ["a missing pageUrl", ""],
  ])("rejects %s with 400 naming pageUrl", async (_name, query) => {
    const { routes } = setup();
    const res = await get(routes.GET, query);
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toMatchObject({ code: "validation_failed", fields: ["pageUrl"] });
  });

  it(`caps the list at ${MAX_PAGE_FEEDBACK} items`, async () => {
    const { repo } = setup();
    const actor = { userId, projectId };
    for (let i = 0; i < MAX_PAGE_FEEDBACK + 3; i++) {
      await createFeedback(repo, actor, { ...validBody, category: "Other" });
    }
    const items = await listPageFeedback(repo, projectId, `${site}/pricing`);
    expect(items).toHaveLength(MAX_PAGE_FEEDBACK);
  });
});

describe("GET /api/projects/:projectId/me", () => {
  it.each([
    ["OWNER", "Owner"],
    ["MEMBER", "Member"],
    ["REVIEWER", "Reviewer"],
  ] as const)("returns { role } for a %s", async (dbRole, role) => {
    const { me } = setup(dbRole);
    const res = await me(
      new Request(`${appUrl}/api/projects/${projectId}/me`, { headers: await headers() }),
      ctx,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ role });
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
