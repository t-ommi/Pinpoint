// Route tests for `PATCH` and `DELETE feedback/:feedbackId/replies/:replyId` and for
// `GET feedback/:feedbackId/replies/:replyId/history` (feedback-improvements Req 10.5, 10.7 to
// 10.10, 12.4, 12.5, 14.3 to 14.5). Requests run through the real `defineRoute` pipeline with a
// real Review_Token; Memberships, Replies and Revisions come from in-memory stores.
import type { ReplyDTO } from "@pinpoint/shared";
import { describe, expect, it } from "vitest";
import { unlimitedRateLimiter } from "../../../test/helpers/rate-limiter";
import { memoryReplyRepo } from "../../../test/helpers/reply-repo";
import type { MembershipRow } from "../guard";
import type { RouteDeps, RouteHandler } from "../http";
import { issueReviewToken } from "../review-token";
import { createReply } from "../services/replies";
import type { RevisionRepo } from "../services/revisions";
import { replyHistoryRoute, replyItemRoutes } from "./replies";

const secret = "reply-item-secret";
const appUrl = "https://app.example.test";
const site = "https://site.example.test";
const projectId = "22222222-2222-4222-8222-222222222222";
const feedbackId = "44444444-4444-4444-8444-444444444444";
const authorId = "11111111-1111-4111-8111-111111111111";
const otherId = "33333333-3333-4333-8333-333333333333";
const unknownId = "66666666-6666-4666-8666-666666666666";
const created = new Date("2026-01-01T00:00:00Z");
const now = new Date("2026-01-02T03:04:05Z");

type DbRole = MembershipRow["role"];

async function setup(roles: { author?: DbRole; other?: DbRole }, archived = false) {
  const users: Record<string, string> = { [authorId]: "Ada Author", [otherId]: "Olly Other" };
  const repo = memoryReplyRepo([feedbackId], users);
  const byUser: Record<string, DbRole | undefined> = {
    [authorId]: roles.author,
    [otherId]: roles.other,
  };
  const deps: Partial<RouteDeps> = {
    rateLimit: unlimitedRateLimiter,
    now: () => now,
    appUrl: () => appUrl,
    reviewTokenSecret: () => secret,
    readProjectOrigins: async (pid) =>
      pid === projectId ? { baseUrl: `${site}/`, allowedOrigins: [] } : null,
    readMembership: async (pid, uid) => {
      const role = pid === projectId ? byUser[uid] : undefined;
      return role === undefined
        ? null
        : { role, project: { id: projectId, archivedAt: archived ? created : null } };
    },
    readResource: async () => {
      throw new Error("item routes must not use the resource reader");
    },
    // Every Reply of `feedbackId` belongs to the path Project. A Reply under a deleted Feedback
    // reads as deleted, like the Prisma reader.
    readItem: async (pid, kind, ids) => {
      if (pid !== projectId || kind !== "reply") return null;
      const row = repo.replies.find((r) => r.id === ids.replyId && r.feedbackId === ids.feedbackId);
      if (row === undefined) return null;
      const deletedAt =
        row.deletedAt ?? (repo.deletedFeedbackIds.has(row.feedbackId) ? created : null);
      return { authorId: row.authorId, deletedAt };
    },
    logError: () => undefined,
  };
  const revisionRepo: RevisionRepo = {
    async listFeedbackRevisions() {
      return [];
    },
    async listReplyRevisions(replyId) {
      return repo.revisions
        .filter((r) => r.replyId === replyId)
        .map((r) => ({
          version: r.version,
          title: null,
          body: r.body,
          category: null,
          savedAt: r.savedAt,
          editor: { name: users[r.editorId] ?? "Unknown" },
        }));
    },
  };
  const reply = await createReply(
    repo,
    { userId: authorId },
    feedbackId,
    { body: "First" },
    created,
  );
  return {
    repo,
    reply,
    routes: replyItemRoutes(repo, deps),
    history: replyHistoryRoute(revisionRepo, deps),
  };
}

async function call(
  handler: RouteHandler,
  method: string,
  replyId: string,
  caller: string,
  body?: unknown,
  suffix = "",
) {
  const { token } = await issueReviewToken(caller, projectId, now, { secret });
  const init: RequestInit = {
    method,
    headers: { authorization: `Bearer ${token}`, origin: site, "content-type": "application/json" },
  };
  if (body !== undefined) init.body = JSON.stringify(body);
  const req = new Request(
    `${appUrl}/api/projects/${projectId}/feedback/${feedbackId}/replies/${replyId}${suffix}`,
    init,
  );
  return handler(req, { params: Promise.resolve({ projectId, feedbackId, replyId }) });
}

async function errorOf(res: Response) {
  return ((await res.json()) as { error: { code: string; fields?: string[] }; current?: ReplyDTO })
    .error;
}

describe("PATCH feedback/:feedbackId/replies/:replyId", () => {
  it("saves the author's edit with 200, a new Content_Version and a Revision", async () => {
    const { repo, reply, routes } = await setup({ author: "REVIEWER" });
    const res = await call(routes.PATCH, "PATCH", reply.id, authorId, {
      body: "  Second  ",
      expectedVersion: 1,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe(site);
    expect(await res.json()).toMatchObject({
      id: reply.id,
      body: "Second",
      contentVersion: 2,
      editedAt: now.toISOString(),
    });
    expect(repo.revisions.map((r) => r.version)).toEqual([1, 2]);
  });

  it("returns the stored Reply unchanged for an equal body", async () => {
    const { repo, reply, routes } = await setup({ author: "MEMBER" });
    const res = await call(routes.PATCH, "PATCH", reply.id, authorId, {
      body: "First",
      expectedVersion: 1,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ body: "First", contentVersion: 1, editedAt: null });
    expect(repo.revisions).toHaveLength(1);
  });

  it("rejects a stale expectedVersion with 409 version_conflict and the current Reply", async () => {
    const { reply, routes } = await setup({ author: "REVIEWER" });
    const first = await call(routes.PATCH, "PATCH", reply.id, authorId, {
      body: "Second",
      expectedVersion: 1,
    });
    expect(first.status).toBe(200);
    const stale = await call(routes.PATCH, "PATCH", reply.id, authorId, {
      body: "Third",
      expectedVersion: 1,
    });
    expect(stale.status).toBe(409);
    const body = (await stale.json()) as { error: { code: string }; current: ReplyDTO };
    expect(body.error.code).toBe("version_conflict");
    expect(body.current).toMatchObject({ id: reply.id, body: "Second", contentVersion: 2 });
  });

  it("rejects an Owner who is not the author with 403 and saves nothing", async () => {
    const { repo, reply, routes } = await setup({ author: "REVIEWER", other: "OWNER" });
    const res = await call(routes.PATCH, "PATCH", reply.id, otherId, {
      body: "Owner edit",
      expectedVersion: 1,
    });
    expect(res.status).toBe(403);
    expect((await errorOf(res)).code).toBe("forbidden");
    expect(repo.updates).toHaveLength(0);
  });

  it.each([
    ["an empty body", { body: "   ", expectedVersion: 1 }, ["body"]],
    ["a missing expectedVersion", { body: "Hi" }, ["expectedVersion"]],
    ["an unknown key", { body: "Hi", expectedVersion: 1, authorId: otherId }, ["authorId"]],
  ])("rejects %s with 400 naming the field", async (_name, payload, fields) => {
    const { repo, reply, routes } = await setup({ author: "OWNER" });
    const res = await call(routes.PATCH, "PATCH", reply.id, authorId, payload);
    expect(res.status).toBe(400);
    expect((await errorOf(res)).fields).toEqual(fields);
    expect(repo.updates).toHaveLength(0);
  });

  it("rejects a malformed Reply ID with 400 naming replyId", async () => {
    const { routes } = await setup({ author: "OWNER" });
    const res = await call(routes.PATCH, "PATCH", "nope", authorId, {
      body: "Hi",
      expectedVersion: 1,
    });
    expect(res.status).toBe(400);
    expect((await errorOf(res)).fields).toEqual(["replyId"]);
  });

  it("returns the Not_Found_Response for an unknown, deleted or Feedback-deleted Reply", async () => {
    const { repo, reply, routes } = await setup({ author: "OWNER" });
    const edit = { body: "Hi", expectedVersion: 1 };
    expect((await call(routes.PATCH, "PATCH", unknownId, authorId, edit)).status).toBe(404);
    repo.deletedFeedbackIds.add(feedbackId);
    expect((await call(routes.PATCH, "PATCH", reply.id, authorId, edit)).status).toBe(404);
    expect(repo.updates).toHaveLength(0);
  });

  it("rejects an edit on an archived Project with 409 project_archived", async () => {
    const { repo, reply, routes } = await setup({ author: "OWNER" }, true);
    const res = await call(routes.PATCH, "PATCH", reply.id, authorId, {
      body: "Hi",
      expectedVersion: 1,
    });
    expect(res.status).toBe(409);
    expect((await errorOf(res)).code).toBe("project_archived");
    expect(repo.updates).toHaveLength(0);
  });
});

describe("DELETE feedback/:feedbackId/replies/:replyId", () => {
  it("soft-deletes for the author with 204 and keeps the Revisions", async () => {
    const { repo, reply, routes } = await setup({ author: "REVIEWER" });
    const res = await call(routes.DELETE, "DELETE", reply.id, authorId);
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect(repo.replies[0]).toMatchObject({ deletedAt: now, deletedById: authorId });
    expect(repo.revisions).toHaveLength(1);
  });

  it("lets an Owner who is not the author delete", async () => {
    const { repo, reply, routes } = await setup({ author: "REVIEWER", other: "OWNER" });
    expect((await call(routes.DELETE, "DELETE", reply.id, otherId)).status).toBe(204);
    expect(repo.replies[0]).toMatchObject({ deletedById: otherId });
  });

  it("rejects a Member who is not the author with 403", async () => {
    const { repo, reply, routes } = await setup({ author: "REVIEWER", other: "MEMBER" });
    const res = await call(routes.DELETE, "DELETE", reply.id, otherId);
    expect(res.status).toBe(403);
    expect(repo.replies[0]?.deletedAt ?? null).toBeNull();
  });

  it("returns the Not_Found_Response for an already deleted Reply and to a non-member", async () => {
    const { reply, routes } = await setup({ author: "OWNER" });
    expect((await call(routes.DELETE, "DELETE", reply.id, authorId)).status).toBe(204);
    const again = await call(routes.DELETE, "DELETE", reply.id, authorId);
    expect(again.status).toBe(404);
    expect(await again.json()).toEqual({ error: { code: "not_found", message: "Not found" } });
    expect((await call(routes.DELETE, "DELETE", reply.id, otherId)).status).toBe(404);
  });

  it("rejects a delete on an archived Project with 409 and a malformed ID with 400", async () => {
    const { repo, reply, routes } = await setup({ author: "OWNER" }, true);
    const res = await call(routes.DELETE, "DELETE", reply.id, authorId);
    expect(res.status).toBe(409);
    expect((await errorOf(res)).code).toBe("project_archived");
    expect(repo.replies[0]?.deletedAt ?? null).toBeNull();
    const bad = await call(routes.DELETE, "DELETE", "nope", authorId);
    expect(bad.status).toBe(400);
    expect((await errorOf(bad)).fields).toEqual(["replyId"]);
  });
});

describe("GET feedback/:feedbackId/replies/:replyId/history", () => {
  async function edited(roles: { author?: DbRole; other?: DbRole }) {
    const s = await setup(roles);
    const res = await call(s.routes.PATCH, "PATCH", s.reply.id, authorId, {
      body: "Second",
      expectedVersion: 1,
    });
    expect(res.status).toBe(200);
    return s;
  }

  it("returns every Revision oldest first, without title or category, to the author", async () => {
    const { reply, history } = await edited({ author: "REVIEWER" });
    const res = await call(history, "GET", reply.id, authorId, undefined, "/history");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      items: [
        { version: 1, body: "First", editorName: "Ada Author", savedAt: created.toISOString() },
        { version: 2, body: "Second", editorName: "Ada Author", savedAt: now.toISOString() },
      ],
    });
  });

  it("rejects a Member who is neither author nor Owner with 403", async () => {
    const { reply, history } = await edited({ author: "REVIEWER", other: "MEMBER" });
    const res = await call(history, "GET", reply.id, otherId, undefined, "/history");
    expect(res.status).toBe(403);
    expect(await res.json()).not.toHaveProperty("items");
  });

  it("returns a deleted Reply's history to an Owner and 404 to its author", async () => {
    const { reply, routes, history } = await edited({ author: "MEMBER", other: "OWNER" });
    expect((await call(routes.DELETE, "DELETE", reply.id, authorId)).status).toBe(204);
    const owner = await call(history, "GET", reply.id, otherId, undefined, "/history");
    expect(owner.status).toBe(200);
    expect(((await owner.json()) as { items: unknown[] }).items).toHaveLength(2);
    const author = await call(history, "GET", reply.id, authorId, undefined, "/history");
    expect(author.status).toBe(404);
  });

  it("returns 404 for an unknown Reply and 400 for a malformed ID", async () => {
    const { history } = await setup({ author: "OWNER" });
    expect((await call(history, "GET", unknownId, authorId, undefined, "/history")).status).toBe(
      404,
    );
    const bad = await call(history, "GET", "nope", authorId, undefined, "/history");
    expect(bad.status).toBe(400);
    expect((await errorOf(bad)).fields).toEqual(["replyId"]);
  });
});
