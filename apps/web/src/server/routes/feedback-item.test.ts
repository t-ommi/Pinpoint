// Route tests for the item guard on `GET`, `PATCH` and `DELETE feedback/:feedbackId` and for
// `GET feedback/:feedbackId/history` (feedback-improvements Req 6.1, 6.2, 9.7, 9.9 to 9.11,
// 12.3, 12.5, 12.6, 13.3 to 13.5, 13.11, 15.6). Requests run through the real `defineRoute`
// pipeline with a real Review_Token; Memberships, Feedback and Revisions come from in-memory
// stores.
import type { Anchor } from "@pinpoint/shared";
import { describe, expect, it } from "vitest";
import { memoryFeedbackItemReader, memoryFeedbackRepo } from "../../../test/helpers/feedback-repo";
import { unlimitedRateLimiter } from "../../../test/helpers/rate-limiter";
import type { MembershipRow } from "../guard";
import type { RouteDeps, RouteHandler } from "../http";
import { issueReviewToken } from "../review-token";
import { createFeedback } from "../services/feedback";
import type { RevisionRepo } from "../services/revisions";
import { feedbackHistoryRoute, feedbackItemRoutes, itemOperationForPatch } from "./feedback";

const secret = "feedback-item-secret";
const appUrl = "https://app.example.test";
const site = "https://site.example.test";
const projectId = "22222222-2222-4222-8222-222222222222";
const authorId = "11111111-1111-4111-8111-111111111111";
const otherId = "33333333-3333-4333-8333-333333333333";
const unknownId = "66666666-6666-4666-8666-666666666666";
const created = new Date("2026-01-01T00:00:00Z");
const now = new Date("2026-01-02T03:04:05Z");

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

type DbRole = MembershipRow["role"];

async function setup(roles: { author?: DbRole; other?: DbRole }, archived = false) {
  const users: Record<string, string> = { [authorId]: "Ada Author", [otherId]: "Olly Other" };
  const repo = memoryFeedbackRepo(
    [{ id: projectId, baseUrl: `${site}/`, allowedOrigins: [] }],
    users,
    () => created,
  );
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
    readItem: memoryFeedbackItemReader(repo),
    logError: () => undefined,
  };
  // Revisions as the Prisma repository returns them: editor name and a saved timestamp.
  const revisionRepo: RevisionRepo = {
    async listFeedbackRevisions(feedbackId) {
      return repo.revisions
        .filter((r) => r.feedbackId === feedbackId)
        .map((r) => ({
          version: r.version,
          title: r.title,
          body: r.body,
          category: r.category,
          savedAt: created,
          editor: { name: users[r.editorId] ?? "Unknown" },
        }));
    },
    async listReplyRevisions() {
      return [];
    },
  };
  const feedback = await createFeedback(
    repo,
    { userId: authorId, role: "Member", projectId },
    {
      pageUrl: `${site}/pricing`,
      title: "Clipped",
      body: "Label cut off",
      category: "Bug",
      priority: "Medium",
      anchor,
    },
  );
  return {
    repo,
    feedback,
    routes: feedbackItemRoutes(repo, deps),
    history: feedbackHistoryRoute(revisionRepo, deps),
  };
}

async function call(
  handler: RouteHandler,
  method: string,
  feedbackId: string,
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
    `${appUrl}/api/projects/${projectId}/feedback/${feedbackId}${suffix}`,
    init,
  );
  return handler(req, { params: Promise.resolve({ projectId, feedbackId }) });
}

async function errorOf(res: Response) {
  return ((await res.json()) as { error: { code: string; fields?: string[] } }).error;
}

describe("DELETE feedback/:feedbackId", () => {
  it("soft-deletes for the Item_Author with 204 and records the deleting User", async () => {
    const { repo, feedback, routes } = await setup({ author: "REVIEWER" });
    const res = await call(routes.DELETE, "DELETE", feedback.id, authorId);
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe(site);
    expect(await res.text()).toBe("");
    expect(repo.feedback[0]).toMatchObject({ deletedAt: now, deletedById: authorId });
    expect(repo.revisions).toHaveLength(1);
  });

  it("lets an Owner who is not the author delete", async () => {
    const { repo, feedback, routes } = await setup({ author: "REVIEWER", other: "OWNER" });
    const res = await call(routes.DELETE, "DELETE", feedback.id, otherId);
    expect(res.status).toBe(204);
    expect(repo.feedback[0]).toMatchObject({ deletedById: otherId });
  });

  it.each([["MEMBER"], ["REVIEWER"]] as const)(
    "rejects a %s who is not the author with 403 and deletes nothing",
    async (other) => {
      const { repo, feedback, routes } = await setup({ author: "MEMBER", other });
      const res = await call(routes.DELETE, "DELETE", feedback.id, otherId);
      expect(res.status).toBe(403);
      expect((await errorOf(res)).code).toBe("forbidden");
      expect(repo.deletions).toHaveLength(0);
    },
  );

  it("returns the Not_Found_Response for an already deleted or unknown Feedback", async () => {
    const { repo, feedback, routes } = await setup({ author: "OWNER" });
    expect((await call(routes.DELETE, "DELETE", feedback.id, authorId)).status).toBe(204);
    for (const id of [feedback.id, unknownId]) {
      const res = await call(routes.DELETE, "DELETE", id, authorId);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: { code: "not_found", message: "Not found" } });
    }
    expect(repo.deletions).toHaveLength(1);
  });

  it("returns 404 to a non-member before the Role check", async () => {
    const { feedback, routes } = await setup({ author: "MEMBER" });
    const res = await call(routes.DELETE, "DELETE", feedback.id, otherId);
    expect(res.status).toBe(404);
  });

  it("rejects a delete on an archived Project with 409 project_archived", async () => {
    const { repo, feedback, routes } = await setup({ author: "OWNER" }, true);
    const res = await call(routes.DELETE, "DELETE", feedback.id, authorId);
    expect(res.status).toBe(409);
    expect((await errorOf(res)).code).toBe("project_archived");
    expect(repo.feedback[0]?.deletedAt ?? null).toBeNull();
  });

  it("rejects a malformed Feedback ID with 400", async () => {
    const { routes } = await setup({ author: "OWNER" });
    const res = await call(routes.DELETE, "DELETE", "not-a-uuid", authorId);
    expect(res.status).toBe(400);
    expect((await errorOf(res)).fields).toEqual(["feedbackId"]);
  });
});

describe("GET feedback/:feedbackId on a Deleted_Item", () => {
  it("returns the deleted Feedback with deletedAt and deletedByName to an Owner", async () => {
    const { feedback, routes } = await setup({ author: "MEMBER", other: "OWNER" });
    expect((await call(routes.DELETE, "DELETE", feedback.id, authorId)).status).toBe(204);
    const res = await call(routes.GET, "GET", feedback.id, otherId);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      id: feedback.id,
      deletedAt: now.toISOString(),
      deletedByName: "Ada Author",
    });
  });

  it("returns the Not_Found_Response to the author who is not an Owner", async () => {
    const { feedback, routes } = await setup({ author: "MEMBER" });
    expect((await call(routes.DELETE, "DELETE", feedback.id, authorId)).status).toBe(204);
    const res = await call(routes.GET, "GET", feedback.id, authorId);
    expect(res.status).toBe(404);
  });
});

describe("PATCH feedback/:feedbackId item guard", () => {
  const edit = { title: "Clipped label", body: "Cut off", category: "Content" };

  it("rejects a Content_Edit and a Priority change on a Deleted_Item with 404, even for an Owner", async () => {
    const { repo, feedback, routes } = await setup({ author: "OWNER" });
    expect((await call(routes.DELETE, "DELETE", feedback.id, authorId)).status).toBe(204);
    for (const body of [{ ...edit, expectedVersion: 1 }, { priority: "High" }]) {
      const res = await call(routes.PATCH, "PATCH", feedback.id, authorId, body);
      expect(res.status).toBe(404);
    }
    expect(repo.contentUpdates).toHaveLength(0);
    expect(repo.updates).toHaveLength(0);
  });

  it("saves a Content_Edit from the author with 200 and rejects a stale one with 409", async () => {
    const { feedback, routes } = await setup({ author: "REVIEWER" });
    const ok = await call(routes.PATCH, "PATCH", feedback.id, authorId, {
      ...edit,
      expectedVersion: 1,
    });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ ...edit, contentVersion: 2 });
    const stale = await call(routes.PATCH, "PATCH", feedback.id, authorId, {
      ...edit,
      title: "Again",
      expectedVersion: 1,
    });
    expect(stale.status).toBe(409);
    expect((await errorOf(stale)).code).toBe("version_conflict");
  });

  it("chooses the item operation from the body", () => {
    expect(itemOperationForPatch({ ...edit, expectedVersion: 1 } as never)).toBe("feedback.edit");
    expect(itemOperationForPatch({ priority: "Low" })).toBe("feedback.priority");
    expect(itemOperationForPatch({ status: "Resolved", priority: "Low" })).toBe("feedback.status");
    expect(itemOperationForPatch({ anchor })).toBe("feedback.reattach");
  });
});

describe("GET feedback/:feedbackId/history", () => {
  async function edited(roles: { author?: DbRole; other?: DbRole }) {
    const s = await setup(roles);
    const res = await call(s.routes.PATCH, "PATCH", s.feedback.id, authorId, {
      title: "Clipped label",
      body: "Cut off",
      category: "Content",
      expectedVersion: 1,
    });
    expect(res.status).toBe(200);
    return s;
  }

  it("returns every Revision oldest first to the Item_Author", async () => {
    const { feedback, history } = await edited({ author: "REVIEWER" });
    const res = await call(history, "GET", feedback.id, authorId, undefined, "/history");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      items: [
        {
          version: 1,
          title: "Clipped",
          body: "Label cut off",
          category: "Bug",
          editorName: "Ada Author",
          savedAt: created.toISOString(),
        },
        {
          version: 2,
          title: "Clipped label",
          body: "Cut off",
          category: "Content",
          editorName: "Ada Author",
          savedAt: created.toISOString(),
        },
      ],
    });
  });

  it("rejects a Member who is neither author nor Owner with 403 and no Revision", async () => {
    const { feedback, history } = await edited({ author: "REVIEWER", other: "MEMBER" });
    const res = await call(history, "GET", feedback.id, otherId, undefined, "/history");
    expect(res.status).toBe(403);
    expect(await res.json()).not.toHaveProperty("items");
  });

  it("returns a Deleted_Item's history to an Owner and 404 to its author", async () => {
    const { feedback, routes, history } = await edited({ author: "MEMBER", other: "OWNER" });
    expect((await call(routes.DELETE, "DELETE", feedback.id, authorId)).status).toBe(204);
    const owner = await call(history, "GET", feedback.id, otherId, undefined, "/history");
    expect(owner.status).toBe(200);
    expect(((await owner.json()) as { items: unknown[] }).items).toHaveLength(2);
    const author = await call(history, "GET", feedback.id, authorId, undefined, "/history");
    expect(author.status).toBe(404);
  });

  it("returns 404 for an unknown Feedback and 400 for a malformed ID", async () => {
    const { history } = await setup({ author: "OWNER" });
    expect((await call(history, "GET", unknownId, authorId, undefined, "/history")).status).toBe(
      404,
    );
    const bad = await call(history, "GET", "nope", authorId, undefined, "/history");
    expect(bad.status).toBe(400);
  });
});
