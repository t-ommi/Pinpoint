// Unit tests for `GET /api/projects/:projectId/deleted` (Req 15.1, 15.2). Requests run through
// the real `defineRoute` pipeline with a Session principal and an in-memory `DeletedRepo`.
import type { DeletedItemDTO, ErrorResponse, ListResponse } from "@pinpoint/shared";
import { describe, expect, it } from "vitest";
import type { RouteDeps } from "../http";
import { DELETED_PAGE_SIZE } from "../services/deleted";
import type {
  DeletedFeedbackRow,
  DeletedRef,
  DeletedReplyRow,
  DeletedRepo,
} from "../services/deleted";
import { deletedRoutes } from "./deleted";

const appUrl = "https://app.example.test";
const ownerId = "11111111-1111-4111-8111-111111111111";
const memberId = "22222222-2222-4222-8222-222222222222";
const reviewerId = "33333333-3333-4333-8333-333333333333";
const strangerId = "44444444-4444-4444-8444-444444444444";
const projectId = "55555555-5555-4555-8555-555555555555";
const secret = "deleted-route-test-secret";

const NOT_FOUND = { error: { code: "not_found", message: "Not found" } };

const uuid = (prefix: string, n: number) =>
  `${prefix}0000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute));

function feedback(n: number, deletedMinute: number | null): DeletedFeedbackRow {
  return {
    id: uuid("f", n),
    pageId: uuid("a", 1),
    authorId: memberId,
    title: `Feedback ${n}`,
    body: `Body ${n}`,
    category: "BUG",
    status: "OPEN",
    priority: "HIGH",
    anchor: null,
    environment: null,
    pinNumber: n,
    contentVersion: 1,
    editedAt: null,
    createdAt: at(0),
    resolvedAt: null,
    area: null,
    groupItems: null,
    markupVersion: 1,
    markupEditedAt: null,
    deletedAt: deletedMinute === null ? null : at(deletedMinute),
    deletedById: deletedMinute === null ? null : ownerId,
    page: { projectId, canonicalUrl: "https://site.test/pricing" },
    author: { name: "Max Member" },
    deletedBy: deletedMinute === null ? null : { name: "Olivia Owner" },
  };
}

function reply(n: number, feedbackN: number, deletedMinute: number | null): DeletedReplyRow {
  return {
    id: uuid("e", n),
    feedbackId: uuid("f", feedbackN),
    authorId: reviewerId,
    body: `Reply ${n}`,
    contentVersion: 1,
    editedAt: null,
    createdAt: at(1),
    author: { name: "Rita Reviewer" },
    deletedAt: deletedMinute === null ? null : at(deletedMinute),
    deletedBy: deletedMinute === null ? null : { name: "Rita Reviewer" },
  };
}

/** In-memory `DeletedRepo` with the same contract as the Prisma one; counts reads. */
function memoryDeletedRepo(rows: { feedback: DeletedFeedbackRow[]; replies: DeletedReplyRow[] }) {
  let reads = 0;
  const repo: DeletedRepo = {
    async listDeletedRefs(pid, after, limit) {
      reads += 1;
      const byId = new Map(rows.feedback.map((f) => [f.id, f]));
      const refs: DeletedRef[] = [
        ...rows.feedback
          .filter((f) => f.page.projectId === pid && f.deletedAt !== null)
          .map((f) => ({ kind: "Feedback" as const, id: f.id, deletedAt: f.deletedAt as Date })),
        ...rows.replies
          .filter((r) => {
            const parent = byId.get(r.feedbackId);
            return (
              r.deletedAt !== null && parent?.page.projectId === pid && parent.deletedAt === null
            );
          })
          .map((r) => ({ kind: "Reply" as const, id: r.id, deletedAt: r.deletedAt as Date })),
      ];
      const key = (r: { deletedAt: Date; id: string }) => `${r.deletedAt.toISOString()}|${r.id}`;
      refs.sort((a, b) => (key(a) < key(b) ? 1 : key(a) > key(b) ? -1 : 0));
      const afterKey = after === null ? null : key({ deletedAt: after.createdAt, id: after.id });
      return refs.filter((r) => afterKey === null || key(r) < afterKey).slice(0, limit);
    },
    async findFeedback(pid, ids) {
      reads += 1;
      return rows.feedback.filter((f) => f.page.projectId === pid && ids.includes(f.id));
    },
    async findReplies(_pid, ids) {
      reads += 1;
      return rows.replies.filter((r) => ids.includes(r.id));
    },
    async listLiveReplies(feedbackIds) {
      reads += 1;
      return rows.replies.filter((r) => feedbackIds.includes(r.feedbackId) && r.deletedAt === null);
    },
  };
  return { repo, reads: () => reads };
}

const roles: Record<string, "OWNER" | "MEMBER" | "REVIEWER"> = {
  [ownerId]: "OWNER",
  [memberId]: "MEMBER",
  [reviewerId]: "REVIEWER",
};

function setup(rows: { feedback: DeletedFeedbackRow[]; replies: DeletedReplyRow[] }) {
  let sessionUser: string | null = ownerId;
  const memory = memoryDeletedRepo(rows);
  const deps: Partial<RouteDeps> = {
    appUrl: () => appUrl,
    sessionUserId: async () => sessionUser,
    readMembership: async (pid, uid) => {
      const role = pid === projectId ? roles[uid] : undefined;
      return role === undefined ? null : { role, project: { id: pid, archivedAt: null } };
    },
    logError: () => undefined,
  };
  const routes = deletedRoutes(memory.repo, deps, { cursorSecret: () => secret });
  const get = (query = "") =>
    routes.GET(new Request(`${appUrl}/api/projects/${projectId}/deleted${query}`), {
      params: Promise.resolve({ projectId }),
    });
  return {
    get,
    reads: memory.reads,
    signInAs: (id: string | null) => {
      sessionUser = id;
    },
  };
}

const entryId = (item: DeletedItemDTO) =>
  item.type === "Feedback" ? item.feedback.id : item.reply.id;

describe("GET /projects/:projectId/deleted", () => {
  it("returns the Deleted_Items to an Owner, newest first, with their details (Req 15.1, 15.8)", async () => {
    const { get } = setup({
      feedback: [feedback(1, 10), feedback(2, null)],
      replies: [reply(1, 1, null), reply(2, 2, 20), reply(3, 2, null)],
    });
    const res = await get();
    expect(res.status).toBe(200);
    const body = (await res.json()) as ListResponse<DeletedItemDTO>;
    expect(body.nextCursor).toBeUndefined();
    expect(body.items.map((i) => [i.type, entryId(i)])).toEqual([
      ["Reply", uuid("e", 2)],
      ["Feedback", uuid("f", 1)],
    ]);
    const [replyEntry, feedbackEntry] = body.items;
    if (replyEntry?.type !== "Reply" || feedbackEntry?.type !== "Feedback") {
      throw new Error("unexpected entry types");
    }
    expect(replyEntry).toMatchObject({
      deletedAt: at(20).toISOString(),
      deletedByName: "Rita Reviewer",
      canonicalUrl: "https://site.test/pricing",
      feedbackTitle: "Feedback 2",
      reply: { body: "Reply 2", authorName: "Rita Reviewer" },
    });
    expect(feedbackEntry).toMatchObject({
      deletedAt: at(10).toISOString(),
      deletedByName: "Olivia Owner",
      canonicalUrl: "https://site.test/pricing",
      feedback: { title: "Feedback 1", authorName: "Max Member" },
    });
    expect(feedbackEntry.replies.map((r) => r.id)).toEqual([uuid("e", 1)]);
  });

  it("pages at most 50 entries with a cursor that continues the list (Req 15.1)", async () => {
    const total = DELETED_PAGE_SIZE + 5;
    const { get } = setup({
      feedback: Array.from({ length: total }, (_, i) => feedback(i + 1, i + 1)),
      replies: [],
    });
    const first = (await (await get()).json()) as ListResponse<DeletedItemDTO>;
    expect(first.items).toHaveLength(DELETED_PAGE_SIZE);
    expect(first.nextCursor).toEqual(expect.any(String));
    const res = await get(`?cursor=${encodeURIComponent(first.nextCursor as string)}`);
    expect(res.status).toBe(200);
    const second = (await res.json()) as ListResponse<DeletedItemDTO>;
    expect(second.nextCursor).toBeUndefined();
    const ids = [...first.items, ...second.items].map(entryId);
    expect(ids).toEqual(Array.from({ length: total }, (_, i) => uuid("f", total - i)));
  });

  it("rejects a bad cursor or an unknown query field with 400", async () => {
    const { get } = setup({ feedback: [feedback(1, 10)], replies: [] });
    const bad = await get("?cursor=not-a-cursor");
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as ErrorResponse).error.fields).toEqual(["cursor"]);
    expect((await get("?status=Open")).status).toBe(400);
  });

  it("gives Members and Reviewers 403 and non-members the Not_Found_Response, reading no Deleted_Item (Req 15.2)", async () => {
    const { get, signInAs, reads } = setup({ feedback: [feedback(1, 10)], replies: [] });
    for (const id of [memberId, reviewerId]) {
      signInAs(id);
      const res = await get();
      expect(res.status).toBe(403);
      expect(JSON.stringify(await res.json())).not.toContain("Feedback 1");
    }
    signInAs(strangerId);
    const res = await get();
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual(NOT_FOUND);
    signInAs(null);
    expect((await get()).status).toBe(401);
    expect(reads()).toBe(0);
  });
});
