// Unit tests for Feedback soft deletion and the Priority filter in services/feedback.ts
// (feedback-improvements Req 7.1, 13.3, 13.5, 13.6, 13.11, 15.6), against the in-memory
// repository, plus the Prisma `where` built by `feedbackFilterWhere`.
import { describe, expect, it } from "vitest";
import { memoryFeedbackRepo } from "../../../test/helpers/feedback-repo";
import {
  deleteFeedback,
  feedbackFilterWhere,
  getFeedbackDetail,
  listPageFeedback,
  listProjectFeedback,
  matchesFeedbackFilter,
  patchFeedback,
} from "./feedback";
import type { FeedbackRow } from "./feedback";
import type { DbPriority } from "../enum-map";
/** The reader of DTOs; it only decides `canEditMarkup` (annotation-tools Req 17.9). */
const VIEWER = { userId: "viewer", role: "Owner" } as const;

const projectId = "33333333-3333-4333-8333-333333333333";
const otherProjectId = "44444444-4444-4444-8444-444444444444";
const pageId = "10000000-0000-4000-8000-000000000001";
const author = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const owner = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const pageUrl = "https://site.example.test/pricing";
const secret = "feedback-delete-test-secret";
const t0 = new Date("2026-01-01T00:00:00Z");
const t1 = new Date("2026-01-02T00:00:00Z");

function row(id: string, minute: number, priority: DbPriority = "NONE"): FeedbackRow {
  return {
    id,
    pageId,
    authorId: author,
    title: `Title ${id}`,
    body: "Body",
    category: "BUG",
    status: "OPEN",
    priority,
    anchor: null,
    environment: null,
    pinNumber: minute + 1,
    contentVersion: 1,
    editedAt: null,
    createdAt: new Date(t0.getTime() + minute * 60_000),
    resolvedAt: null,
    area: null,
    groupItems: null,
    markupVersion: 1,
    markupEditedAt: null,
    page: { projectId, canonicalUrl: pageUrl },
    author: { name: "Ann" },
  };
}

const ids = {
  a: "00000000-0000-4000-8000-00000000000a",
  b: "00000000-0000-4000-8000-00000000000b",
  c: "00000000-0000-4000-8000-00000000000c",
};

function setup() {
  const repo = memoryFeedbackRepo([], { [author]: "Ann", [owner]: "Olga" });
  repo.pages = [{ id: pageId, projectId, canonicalUrl: pageUrl }];
  repo.feedback = [row(ids.a, 0, "URGENT"), row(ids.b, 1, "LOW"), row(ids.c, 2, "URGENT")];
  return repo;
}

const active = (userId: string) => ({ userId, archived: false });

describe("deleteFeedback", () => {
  it("sets deletedAt and the deleting User and keeps the row stored (Req 13.3)", async () => {
    const repo = setup();
    await deleteFeedback(repo, projectId, ids.a, active(owner), t1);
    const stored = repo.feedback.find((f) => f.id === ids.a);
    expect(stored).toMatchObject({ deletedAt: t1, deletedById: owner, title: `Title ${ids.a}` });
    expect(repo.feedback).toHaveLength(3);
  });

  it("gives the Not_Found_Response for an already deleted Feedback (Req 13.5)", async () => {
    const repo = setup();
    await deleteFeedback(repo, projectId, ids.a, active(author), t0);
    await expect(deleteFeedback(repo, projectId, ids.a, active(owner), t1)).rejects.toMatchObject({
      status: 404,
    });
    // The first deletion is kept.
    expect(repo.feedback.find((f) => f.id === ids.a)).toMatchObject({
      deletedAt: t0,
      deletedById: author,
    });
  });

  it("gives the Not_Found_Response for a missing Feedback or one of another Project", async () => {
    const repo = setup();
    await expect(
      deleteFeedback(repo, otherProjectId, ids.a, active(owner), t1),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      deleteFeedback(repo, projectId, "00000000-0000-4000-8000-0000000000ff", active(owner), t1),
    ).rejects.toMatchObject({ status: 404 });
    expect(repo.feedback.every((f) => f.deletedAt === undefined)).toBe(true);
  });

  it("rejects deletion on an archived Project with 409 project_archived (Req 13.11)", async () => {
    const repo = setup();
    await expect(
      deleteFeedback(repo, projectId, ids.a, { userId: owner, archived: true }, t1),
    ).rejects.toMatchObject({ status: 409, code: "project_archived" });
    expect(repo.deletions).toEqual([]);
    expect(repo.feedback.find((f) => f.id === ids.a)?.deletedAt).toBeUndefined();
  });

  it("checks Not_Found before archived for a deleted Feedback", async () => {
    const repo = setup();
    await deleteFeedback(repo, projectId, ids.a, active(owner), t0);
    await expect(
      deleteFeedback(repo, projectId, ids.a, { userId: owner, archived: true }, t1),
    ).rejects.toMatchObject({ status: 404 });
  });
});

describe("reads exclude a deleted Feedback (Req 13.6)", () => {
  it("drops it from the page list, the project list and the detail read", async () => {
    const repo = setup();
    await deleteFeedback(repo, projectId, ids.a, active(owner), t1);

    const page = await listPageFeedback(repo, projectId, pageUrl, VIEWER);
    expect(page.map((f) => f.id)).toEqual([ids.b, ids.c]);
    const list = await listProjectFeedback(repo, projectId, {}, VIEWER, { secret });
    expect(list.items.map((f) => f.id)).toEqual([ids.c, ids.b]);

    await expect(getFeedbackDetail(repo, projectId, ids.a, VIEWER)).rejects.toMatchObject({
      status: 404,
    });
  });

  it("returns it with deletedAt and deletedByName only with includeDeleted (Req 15.6)", async () => {
    const repo = setup();
    await deleteFeedback(repo, projectId, ids.a, active(owner), t1);
    const dto = await getFeedbackDetail(repo, projectId, ids.a, VIEWER, { includeDeleted: true });
    expect(dto).toMatchObject({
      id: ids.a,
      deletedAt: t1.toISOString(),
      deletedByName: "Olga",
    });
    // A Visible_Feedback read with includeDeleted carries no deleted fields.
    const visible = await getFeedbackDetail(repo, projectId, ids.b, VIEWER, {
      includeDeleted: true,
    });
    expect(visible).not.toHaveProperty("deletedAt");
    expect(visible).not.toHaveProperty("deletedByName");
  });

  it("gives the Not_Found_Response to a PATCH of a deleted Feedback", async () => {
    const repo = setup();
    await deleteFeedback(repo, projectId, ids.a, active(owner), t1);
    await expect(
      patchFeedback(repo, projectId, ids.a, { status: "Resolved" }, t1, {
        userId: owner,
        role: "Owner",
        archived: false,
      }),
    ).rejects.toMatchObject({ status: 404 });
    expect(repo.updates).toEqual([]);
  });
});

describe("Priority filter (Req 7.1)", () => {
  it("lists only Visible_Feedback with the requested Priority", async () => {
    const repo = setup();
    const urgent = await listProjectFeedback(repo, projectId, { priority: "Urgent" }, VIEWER, {
      secret,
    });
    expect(urgent.items.map((f) => f.id)).toEqual([ids.c, ids.a]);

    await deleteFeedback(repo, projectId, ids.c, active(owner), t1);
    const after = await listProjectFeedback(repo, projectId, { priority: "Urgent" }, VIEWER, {
      secret,
    });
    expect(after.items.map((f) => f.id)).toEqual([ids.a]);

    const none = await listProjectFeedback(repo, projectId, { priority: "None" }, VIEWER, {
      secret,
    });
    expect(none.items).toEqual([]);
  });

  it("matchesFeedbackFilter rejects Deleted_Items and checks priority", () => {
    const item = {
      status: "Open",
      category: "Bug",
      authorId: author,
      pageId,
      priority: "High",
    } as const;
    expect(matchesFeedbackFilter(item, { priority: "High" })).toBe(true);
    expect(matchesFeedbackFilter(item, { priority: "Low" })).toBe(false);
    expect(matchesFeedbackFilter({ ...item, deletedAt: null }, {})).toBe(true);
    expect(matchesFeedbackFilter({ ...item, deletedAt: t1 }, {})).toBe(false);
  });

  it("feedbackFilterWhere always adds deletedAt: null and maps priority", () => {
    expect(feedbackFilterWhere(projectId, {}, null)).toEqual({
      page: { projectId },
      deletedAt: null,
    });
    expect(feedbackFilterWhere(projectId, { priority: "Urgent" }, null)).toEqual({
      page: { projectId },
      deletedAt: null,
      priority: "URGENT",
    });
  });
});
