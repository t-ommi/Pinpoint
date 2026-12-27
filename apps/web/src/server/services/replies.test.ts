// Unit tests for Reply edit, deletion and Revision 1 in services/replies.ts (feedback-improvements
// Req 10.5, 10.6, 10.8, 10.10, 12.1, 14.3, 14.5, 14.6, 14.9), against the in-memory repository.
import { describe, expect, it } from "vitest";
import { memoryReplyRepo } from "../../../test/helpers/reply-repo";
import { createReply, decideReplyEdit, deleteReply, editReply, listReplies } from "./replies";

const author = "11111111-1111-4111-8111-111111111111";
const owner = "44444444-4444-4444-8444-444444444444";
const feedbackId = "33333333-3333-4333-8333-333333333333";
const otherFeedbackId = "55555555-5555-4555-8555-555555555555";
const t0 = new Date("2026-01-01T00:00:00Z");
const t1 = new Date("2026-01-01T00:05:00Z");
const t2 = new Date("2026-01-01T00:10:00Z");

const active = (userId: string) => ({ userId, archived: false });
const archived = (userId: string) => ({ userId, archived: true });

async function setup() {
  const repo = memoryReplyRepo([feedbackId, otherFeedbackId], { [author]: "Ann", [owner]: "Olga" });
  const reply = await createReply(repo, { userId: author }, feedbackId, { body: "Original" }, t0);
  return { repo, reply };
}

describe("createReply", () => {
  it("stores Revision 1 with the original body, the author and the creation time", async () => {
    const { repo, reply } = await setup();
    expect(reply).toMatchObject({ contentVersion: 1, editedAt: null, body: "Original" });
    expect(repo.revisions).toEqual([
      { replyId: reply.id, version: 1, body: "Original", editorId: author, savedAt: t0 },
    ]);
  });

  it("saves neither the Reply nor the Revision when the Revision insert fails", async () => {
    const repo = memoryReplyRepo([feedbackId]);
    repo.revisionFailures.push(new Error("revision insert failed"));
    await expect(
      createReply(repo, { userId: author }, feedbackId, { body: "Hi" }, t0),
    ).rejects.toThrow("revision insert failed");
    expect(repo.replies).toEqual([]);
    expect(repo.revisions).toEqual([]);
  });
});

describe("decideReplyEdit", () => {
  it("reports a conflict for a stale version, even with an equal body", () => {
    expect(decideReplyEdit({ body: "a", contentVersion: 2 }, "b", 1)).toBe("conflict");
    expect(decideReplyEdit({ body: "a", contentVersion: 2 }, "a", 1)).toBe("conflict");
  });

  it("reports a no-op for an equal body and an update otherwise", () => {
    expect(decideReplyEdit({ body: "a", contentVersion: 1 }, "a", 1)).toBe("noop");
    expect(decideReplyEdit({ body: "a", contentVersion: 1 }, "b", 1)).toBe("update");
  });
});

describe("editReply", () => {
  it("saves the trimmed body, increases the version, sets editedAt and adds a Revision", async () => {
    const { repo, reply } = await setup();
    const result = await editReply(
      repo,
      active(author),
      feedbackId,
      reply.id,
      { body: "  Fixed typo \n", expectedVersion: 1 },
      t1,
    );

    expect(result).toEqual({
      kind: "updated",
      reply: {
        ...reply,
        body: "Fixed typo",
        contentVersion: 2,
        editedAt: t1.toISOString(),
      },
    });
    expect(repo.revisions.map((r) => [r.version, r.body, r.editorId, r.savedAt])).toEqual([
      [1, "Original", author, t0],
      [2, "Fixed typo", author, t1],
    ]);
    expect((await listReplies(repo, feedbackId))[0]?.body).toBe("Fixed typo");
  });

  it("returns the Reply unchanged when the trimmed body equals the current body", async () => {
    const { repo, reply } = await setup();
    const result = await editReply(
      repo,
      active(author),
      feedbackId,
      reply.id,
      { body: " Original ", expectedVersion: 1 },
      t1,
    );

    expect(result).toEqual({ kind: "unchanged", reply });
    expect(repo.updates).toEqual([]);
    expect(repo.revisions).toHaveLength(1);
  });

  it("reports a conflict with the current Reply for a stale version and changes nothing", async () => {
    const { repo, reply } = await setup();
    await editReply(
      repo,
      active(author),
      feedbackId,
      reply.id,
      { body: "v2", expectedVersion: 1 },
      t1,
    );
    const before = structuredClone([repo.replies, repo.revisions]);

    const result = await editReply(
      repo,
      active(author),
      feedbackId,
      reply.id,
      { body: "v2 from a stale tab", expectedVersion: 1 },
      t2,
    );

    expect(result).toEqual({
      kind: "conflict",
      current: { ...reply, body: "v2", contentVersion: 2, editedAt: t1.toISOString() },
    });
    expect([repo.replies, repo.revisions]).toEqual(before);
  });

  it("saves exactly one of two concurrent edits with the same expected version", async () => {
    const { repo, reply } = await setup();
    const results = await Promise.all([
      editReply(repo, active(author), feedbackId, reply.id, { body: "A", expectedVersion: 1 }, t1),
      editReply(repo, active(author), feedbackId, reply.id, { body: "B", expectedVersion: 1 }, t1),
    ]);

    expect(results.map((r) => r.kind).sort()).toEqual(["conflict", "updated"]);
    expect(repo.revisions.map((r) => r.version)).toEqual([1, 2]);
    const saved = repo.replies[0];
    expect(saved?.contentVersion).toBe(2);
    expect(repo.revisions[1]?.body).toBe(saved?.body);
  });

  it("rolls back the body change when the Revision insert fails", async () => {
    const { repo, reply } = await setup();
    repo.revisionFailures.push(new Error("revision insert failed"));
    await expect(
      editReply(
        repo,
        active(author),
        feedbackId,
        reply.id,
        { body: "New", expectedVersion: 1 },
        t1,
      ),
    ).rejects.toThrow("revision insert failed");
    expect(repo.replies[0]).toMatchObject({ body: "Original", contentVersion: 1, editedAt: null });
    expect(repo.revisions).toHaveLength(1);
  });

  it("gives the Not_Found_Response for no such Reply and for a Reply of another Feedback", async () => {
    const { repo, reply } = await setup();
    const missing = "66666666-6666-4666-8666-666666666666";
    const edit = { body: "X", expectedVersion: 1 };
    await expect(
      editReply(repo, active(author), feedbackId, missing, edit, t1),
    ).rejects.toMatchObject({ status: 404, code: "not_found" });
    await expect(
      editReply(repo, active(author), otherFeedbackId, reply.id, edit, t1),
    ).rejects.toMatchObject({ status: 404, code: "not_found" });
    expect(repo.revisions).toHaveLength(1);
  });

  it("gives the Not_Found_Response for a deleted Reply and for a Reply of deleted Feedback", async () => {
    const { repo, reply } = await setup();
    const edit = () =>
      editReply(repo, active(author), feedbackId, reply.id, { body: "X", expectedVersion: 1 }, t2);

    repo.deletedFeedbackIds.add(feedbackId);
    await expect(edit()).rejects.toMatchObject({ status: 404 });
    repo.deletedFeedbackIds.clear();
    await deleteReply(repo, active(owner), feedbackId, reply.id, t1);
    await expect(edit()).rejects.toMatchObject({ status: 404 });
    expect(repo.revisions).toHaveLength(1);
  });

  it("rejects an edit on an archived Project with 409 and leaves the Reply unchanged", async () => {
    const { repo, reply } = await setup();
    await expect(
      editReply(
        repo,
        archived(author),
        feedbackId,
        reply.id,
        { body: "X", expectedVersion: 1 },
        t1,
      ),
    ).rejects.toMatchObject({ status: 409, code: "project_archived" });
    expect(repo.replies[0]).toMatchObject({ body: "Original", contentVersion: 1 });
    expect(repo.updates).toEqual([]);
  });
});

describe("deleteReply", () => {
  it("records the deleted timestamp and deleting User and keeps the Reply and its Revisions", async () => {
    const { repo, reply } = await setup();
    await deleteReply(repo, active(owner), feedbackId, reply.id, t1);

    expect(repo.replies).toHaveLength(1);
    expect(repo.replies[0]).toMatchObject({ id: reply.id, deletedAt: t1, deletedById: owner });
    expect(repo.revisions).toHaveLength(1);
  });

  it("gives the Not_Found_Response when the Reply is already deleted", async () => {
    const { repo, reply } = await setup();
    await deleteReply(repo, active(author), feedbackId, reply.id, t1);
    await expect(deleteReply(repo, active(author), feedbackId, reply.id, t2)).rejects.toMatchObject(
      {
        status: 404,
        code: "not_found",
      },
    );
    expect(repo.replies[0]).toMatchObject({ deletedAt: t1, deletedById: author });
  });

  it("gives the Not_Found_Response when the Feedback is deleted or the Reply is not in it", async () => {
    const { repo, reply } = await setup();
    await expect(
      deleteReply(repo, active(author), otherFeedbackId, reply.id, t1),
    ).rejects.toMatchObject({ status: 404 });
    repo.deletedFeedbackIds.add(feedbackId);
    await expect(deleteReply(repo, active(author), feedbackId, reply.id, t1)).rejects.toMatchObject(
      { status: 404 },
    );
    expect(repo.replies[0]?.deletedAt).toBeNull();
  });

  it("rejects a deletion on an archived Project with 409 and leaves the Reply unchanged", async () => {
    const { repo, reply } = await setup();
    await expect(
      deleteReply(repo, archived(owner), feedbackId, reply.id, t1),
    ).rejects.toMatchObject({
      status: 409,
      code: "project_archived",
    });
    expect(repo.replies[0]?.deletedAt).toBeNull();
  });
});

describe("listReplies", () => {
  it("excludes deleted Replies and every Reply of deleted Feedback", async () => {
    const { repo, reply } = await setup();
    const kept = await createReply(repo, { userId: owner }, feedbackId, { body: "Kept" }, t1);
    await deleteReply(repo, active(author), feedbackId, reply.id, t2);

    expect((await listReplies(repo, feedbackId)).map((r) => r.id)).toEqual([kept.id]);
    repo.deletedFeedbackIds.add(feedbackId);
    expect(await listReplies(repo, feedbackId)).toEqual([]);
  });
});
