// Unit tests for the Reply endpoints and services/replies.ts (Req 6.7, 6.9, 19.2 to 19.4, 5.7).
// Requests run through the real `defineRoute` pipeline with a real Review_Token; Memberships,
// Feedback ownership and Replies come from in-memory stores.
import type { ErrorResponse, ListResponse, ReplyDTO } from "@pinpoint/shared";
import { describe, expect, it } from "vitest";
import { memoryReplyRepo } from "../../../test/helpers/reply-repo";
import type { MembershipRow } from "../guard";
import type { RouteDeps } from "../http";
import { unlimitedRateLimiter } from "../../../test/helpers/rate-limiter";
import { issueReviewToken } from "../review-token";
import { listReplies, orderThread } from "../services/replies";
import { replyRoutes } from "./replies";

const secret = "replies-test-secret";
const appUrl = "https://app.example.test";
const userId = "11111111-1111-4111-8111-111111111111";
const otherUser = "44444444-4444-4444-8444-444444444444";
const projectId = "22222222-2222-4222-8222-222222222222";
const feedbackId = "33333333-3333-4333-8333-333333333333";
const foreignFeedbackId = "55555555-5555-4555-8555-555555555555";
const site = "https://site.example.test";
const now = new Date("2026-01-01T00:00:00Z");

function setup(
  options: { role?: MembershipRow["role"] | null; archived?: boolean; clock?: () => Date } = {},
) {
  const role = options.role === undefined ? "REVIEWER" : options.role;
  const repo = memoryReplyRepo([feedbackId, foreignFeedbackId], {
    [userId]: "Rita Reviewer",
    [otherUser]: "Olga Owner",
  });
  const deps: Partial<RouteDeps> = {
    rateLimit: unlimitedRateLimiter,
    now: options.clock ?? (() => now),
    appUrl: () => appUrl,
    reviewTokenSecret: () => secret,
    readProjectOrigins: async (pid) =>
      pid === projectId ? { baseUrl: `${site}/`, allowedOrigins: [site] } : null,
    readMembership: async (pid, uid) =>
      role !== null && pid === projectId && uid === userId
        ? {
            role,
            project: { id: projectId, archivedAt: options.archived ? now : null },
          }
        : null,
    // Only `feedbackId` belongs to the path Project; `foreignFeedbackId` is another Project's.
    readResource: async (pid, kind, id) =>
      pid === projectId && kind === "feedback" && id === feedbackId,
    logError: () => undefined,
  };
  return { repo, routes: replyRoutes(repo, deps) };
}

async function headers(): Promise<Record<string, string>> {
  const { token } = await issueReviewToken(userId, projectId, now, { secret });
  return { authorization: `Bearer ${token}`, origin: site, "content-type": "application/json" };
}

const ctxFor = (fid: string) => ({ params: Promise.resolve({ projectId, feedbackId: fid }) });
const url = (fid: string) => `${appUrl}/api/projects/${projectId}/feedback/${fid}/replies`;

async function post(
  routes: ReturnType<typeof setup>["routes"],
  body: unknown,
  fid: string = feedbackId,
) {
  const req = new Request(url(fid), {
    method: "POST",
    headers: await headers(),
    body: JSON.stringify(body),
  });
  return routes.POST(req, ctxFor(fid));
}

async function get(routes: ReturnType<typeof setup>["routes"], fid: string = feedbackId) {
  return routes.GET(new Request(url(fid), { headers: await headers() }), ctxFor(fid));
}

describe("POST /feedback/:feedbackId/replies", () => {
  it("stores the trimmed body with the principal as author and the server time", async () => {
    const { repo, routes } = setup();
    const res = await post(routes, { body: "  Agreed, fixing now. \n" });

    expect(res.status).toBe(201);
    expect(res.headers.get("access-control-allow-origin")).toBe(site);
    const dto = (await res.json()) as ReplyDTO;
    expect(dto).toMatchObject({
      feedbackId,
      authorId: userId,
      authorName: "Rita Reviewer",
      body: "Agreed, fixing now.",
      createdAt: now.toISOString(),
    });
    expect(repo.created).toEqual([
      { feedbackId, authorId: userId, body: "Agreed, fixing now.", createdAt: now },
    ]);
  });

  it("ignores author fields in the request body (Req 6.9)", async () => {
    const { repo, routes } = setup();
    const res = await post(routes, {
      body: "Mine",
      authorId: otherUser,
      author: { id: otherUser, name: "Olga Owner" },
    });

    expect(res.status).toBe(201);
    const dto = (await res.json()) as ReplyDTO;
    expect(dto.authorId).toBe(userId);
    expect(repo.created.map((r) => r.authorId)).toEqual([userId]);
    expect(Object.keys(repo.created[0] ?? {}).sort()).toEqual([
      "authorId",
      "body",
      "createdAt",
      "feedbackId",
    ]);
  });

  it.each([
    ["an empty body after trimming", { body: "   \t\n " }],
    ["a body over 5,000 characters", { body: "x".repeat(5001) }],
    ["a missing body", {}],
    ["a non-string body", { body: 42 }],
  ])("rejects %s with 400 naming body and creates nothing", async (_name, payload) => {
    const { repo, routes } = setup();
    const res = await post(routes, payload);

    expect(res.status).toBe(400);
    const error = (await res.json()) as ErrorResponse;
    expect(error.error.fields).toEqual(["body"]);
    expect(repo.created).toHaveLength(0);
  });

  it("accepts a body of exactly 5,000 characters after trimming", async () => {
    const { routes } = setup();
    const res = await post(routes, { body: ` ${"y".repeat(5000)} ` });
    expect(res.status).toBe(201);
    expect(((await res.json()) as ReplyDTO).body).toHaveLength(5000);
  });

  it("rejects unknown keys with 400 naming them", async () => {
    const { repo, routes } = setup();
    const res = await post(routes, { body: "Hi", createdAt: "2020-01-01T00:00:00Z" });

    expect(res.status).toBe(400);
    expect(((await res.json()) as ErrorResponse).error.fields).toEqual(["createdAt"]);
    expect(repo.created).toHaveLength(0);
  });

  it("gives the Not_Found_Response for a Feedback of another Project", async () => {
    const { repo, routes } = setup();
    const res = await post(routes, { body: "Hi" }, foreignFeedbackId);

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: { code: "not_found", message: "Not found" } });
    expect(repo.created).toHaveLength(0);
  });

  it("gives the Not_Found_Response to a non-member", async () => {
    const { repo, routes } = setup({ role: null });
    const res = await post(routes, { body: "Hi" });
    expect(res.status).toBe(404);
    expect(repo.created).toHaveLength(0);
  });

  it("rejects a Reply on an archived Project with 409", async () => {
    const { repo, routes } = setup({ archived: true });
    const res = await post(routes, { body: "Hi" });
    expect(res.status).toBe(409);
    expect(repo.created).toHaveLength(0);
  });
});

describe("GET /feedback/:feedbackId/replies", () => {
  it("returns every Reply ordered by creation time, then ID, with author names", async () => {
    const { repo, routes } = setup();
    const t1 = new Date("2026-01-01T00:00:01Z");
    const t2 = new Date("2026-01-01T00:00:02Z");
    // Stored out of order, with a tie at t1 broken by ID.
    repo.replies.push(
      {
        id: "c",
        feedbackId,
        authorId: userId,
        body: "third",
        contentVersion: 1,
        editedAt: null,
        createdAt: t2,
        author: { name: "R" },
      },
      {
        id: "b",
        feedbackId,
        authorId: otherUser,
        body: "second",
        contentVersion: 1,
        editedAt: null,
        createdAt: t1,
        author: { name: "O" },
      },
      {
        id: "a",
        feedbackId,
        authorId: userId,
        body: "first",
        contentVersion: 1,
        editedAt: null,
        createdAt: t1,
        author: { name: "R" },
      },
      {
        id: "z",
        feedbackId: foreignFeedbackId,
        authorId: userId,
        body: "other thread",
        contentVersion: 1,
        editedAt: null,
        createdAt: now,
        author: { name: "R" },
      },
    );

    const res = await get(routes);
    expect(res.status).toBe(200);
    const { items } = (await res.json()) as ListResponse<ReplyDTO>;
    expect(items.map((r) => r.body)).toEqual(["first", "second", "third"]);
    expect(items[1]).toEqual({
      id: "b",
      feedbackId,
      authorId: otherUser,
      authorName: "O",
      body: "second",
      contentVersion: 1,
      editedAt: null,
      createdAt: t1.toISOString(),
    });
  });

  it("returns an empty list for a Feedback without Replies", async () => {
    const { routes } = setup();
    const res = await get(routes);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [] });
  });

  it("shows a created Reply as the last Reply in the thread", async () => {
    let tick = 0;
    const { routes } = setup({ clock: () => new Date(now.getTime() + 1000 * tick++) });
    expect((await post(routes, { body: "one" })).status).toBe(201);
    expect((await post(routes, { body: "two" })).status).toBe(201);
    const { items } = (await (await get(routes)).json()) as ListResponse<ReplyDTO>;
    expect(items.map((r) => r.body)).toEqual(["one", "two"]);
  });

  it("gives the Not_Found_Response for a Feedback of another Project", async () => {
    const { routes } = setup();
    const res = await get(routes, foreignFeedbackId);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: { code: "not_found", message: "Not found" } });
  });
});

describe("orderThread", () => {
  it("orders by time, breaks ties by ID and leaves the input unchanged", () => {
    const input = [
      { id: "b", createdAt: "2026-01-01T00:00:01.000Z" },
      { id: "c", createdAt: "2026-01-01T00:00:00.000Z" },
      { id: "a", createdAt: "2026-01-01T00:00:01.000Z" },
    ];
    const copy = structuredClone(input);
    expect(orderThread(input).map((r) => r.id)).toEqual(["c", "a", "b"]);
    expect(input).toEqual(copy);
  });

  it("listReplies applies thread order to repository rows", async () => {
    const { repo } = setup();
    const t = new Date("2026-01-01T00:00:00Z");
    repo.replies.push(
      {
        id: "2",
        feedbackId,
        authorId: userId,
        body: "b",
        contentVersion: 1,
        editedAt: null,
        createdAt: t,
        author: { name: "R" },
      },
      {
        id: "1",
        feedbackId,
        authorId: userId,
        body: "a",
        contentVersion: 1,
        editedAt: null,
        createdAt: t,
        author: { name: "R" },
      },
    );
    expect((await listReplies(repo, feedbackId)).map((r) => r.id)).toEqual(["1", "2"]);
  });
});
