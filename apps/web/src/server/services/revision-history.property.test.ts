// Feature: feedback-improvements, Property 17: Revision_History invariant over operation sequences
//
// For any sequence of operations on one Feedback and its Replies against an in-memory repository,
// drawn from: content edits with matching, stale or missing `expectedVersion`; no-op edits;
// Status, Priority and Anchor patches; and Reply creation and edits; after each step the
// Revision_History of every item contains exactly one Revision for each version from 1 to the
// item's `contentVersion`, the latest Revision's content equals the item's content, a stale edit
// changes nothing and reports a conflict, a no-op edit changes nothing, and a non-content patch
// leaves `contentVersion` and the history unchanged.
//
// **Validates: Requirements 6.4, 9.7, 9.8, 9.10, 10.5, 10.6, 10.8, 12.1, 12.11**
//
// Operations run through the service functions (`createFeedback`, `patchFeedback`, `createReply`,
// `editReply`) on the in-memory repositories. A request without `expectedVersion` never reaches
// a service: the request schemas reject it, which the test checks before skipping the call.
import { ContentEditInput, EditReplyInput, PatchFeedbackInput } from "@pinpoint/shared";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { memoryFeedbackRepo } from "../../../test/helpers/feedback-repo";
import type { MemoryFeedbackRepo } from "../../../test/helpers/feedback-repo";
import { memoryReplyRepo } from "../../../test/helpers/reply-repo";
import type { MemoryReplyRepo } from "../../../test/helpers/reply-repo";
import { anchorAt, revisionOps, staleVersion } from "../__arbitraries__/revision-ops";
import type { RevisionOp } from "../__arbitraries__/revision-ops";
import { VersionConflict } from "../errors";
import { createFeedback, patchFeedback, toFeedbackDTO } from "./feedback";
import type { PatchActor } from "./feedback";
import { createReply, editReply } from "./replies";

const projectId = "33333333-3333-4333-8333-333333333333";
const authorId = "44444444-4444-4444-8444-444444444444";
const site = "https://site.example.test";
const start = new Date("2026-01-01T00:00:00Z").getTime();

const actor: PatchActor = { userId: authorId, role: "Member", archived: false };

type World = { fb: MemoryFeedbackRepo; rp: MemoryReplyRepo; feedbackId: string };

function feedbackRow(w: World) {
  const row = w.fb.feedback.find((f) => f.id === w.feedbackId);
  if (row === undefined) throw new Error("Feedback missing");
  return row;
}

/** Everything a non-content operation must leave untouched. */
function snapshot(w: World) {
  const row = feedbackRow(w);
  return {
    feedback: {
      title: row.title,
      body: row.body,
      category: row.category,
      contentVersion: row.contentVersion,
      editedAt: row.editedAt,
    },
    feedbackRevisions: structuredClone(w.fb.revisions),
    replies: w.rp.replies.map((r) => ({
      id: r.id,
      body: r.body,
      contentVersion: r.contentVersion,
      editedAt: r.editedAt,
    })),
    replyRevisions: structuredClone(w.rp.revisions),
  };
}

/** The Revision invariant (design "Revision invariant") for every item. */
function expectInvariant(w: World) {
  const row = feedbackRow(w);
  const fbRevs = w.fb.revisions.filter((r) => r.feedbackId === row.id);
  expect(fbRevs.map((r) => r.version).sort((a, b) => a - b)).toEqual(
    Array.from({ length: row.contentVersion }, (_, i) => i + 1),
  );
  const latest = fbRevs.find((r) => r.version === row.contentVersion);
  expect(latest).toMatchObject({ title: row.title, body: row.body, category: row.category });

  for (const reply of w.rp.replies) {
    const revs = w.rp.revisions.filter((r) => r.replyId === reply.id);
    expect(revs.map((r) => r.version).sort((a, b) => a - b)).toEqual(
      Array.from({ length: reply.contentVersion }, (_, i) => i + 1),
    );
    expect(revs.find((r) => r.version === reply.contentVersion)?.body).toBe(reply.body);
  }
  // No Revision belongs to an item that does not exist.
  expect(w.fb.revisions.every((r) => r.feedbackId === row.id)).toBe(true);
  const replyIds = new Set(w.rp.replies.map((r) => r.id));
  expect(w.rp.revisions.every((r) => replyIds.has(r.replyId))).toBe(true);
}

async function apply(w: World, op: RevisionOp, now: Date) {
  const before = snapshot(w);
  const row = feedbackRow(w);
  const unchanged = () => expect(snapshot(w)).toEqual(before);

  switch (op.kind) {
    case "feedbackEdit": {
      const content = { title: op.title, body: op.body, category: op.category };
      if (op.version === "missing") {
        // Without `expectedVersion` the body is neither a valid Content_Edit nor a triage patch.
        expect(PatchFeedbackInput.safeParse(content).success).toBe(false);
        unchanged();
        return;
      }
      const expectedVersion =
        op.version === "current"
          ? row.contentVersion
          : staleVersion(row.contentVersion, op.staleBy);
      const input = ContentEditInput.parse({ ...content, expectedVersion });
      const call = patchFeedback(w.fb, projectId, w.feedbackId, input, now, actor);
      if (op.version === "stale") {
        await expect(call).rejects.toBeInstanceOf(VersionConflict);
        unchanged();
        return;
      }
      const dto = await call;
      const after = feedbackRow(w);
      const isNoop =
        op.title === row.title &&
        op.body === row.body &&
        op.category === toFeedbackDTO(row, actor).category;
      if (isNoop) {
        unchanged();
        return;
      }
      expect(after.contentVersion).toBe(before.feedback.contentVersion + 1);
      expect(after.editedAt).toEqual(now);
      expect(dto.contentVersion).toBe(after.contentVersion);
      expect(w.fb.revisions).toEqual([
        ...before.feedbackRevisions,
        expect.objectContaining({ version: after.contentVersion, editorId: authorId }),
      ]);
      expect(snapshot(w).replyRevisions).toEqual(before.replyRevisions);
      return;
    }
    case "feedbackNoop": {
      const input = ContentEditInput.parse({
        title: row.title,
        body: row.body,
        category: toFeedbackDTO(row, actor).category,
        expectedVersion: row.contentVersion,
      });
      await patchFeedback(w.fb, projectId, w.feedbackId, input, now, actor);
      unchanged();
      return;
    }
    case "triage": {
      const { kind: _kind, ...patch } = op;
      await patchFeedback(w.fb, projectId, w.feedbackId, patch, now, actor);
      unchanged();
      return;
    }
    case "replyCreate": {
      const body = EditReplyInput.shape.body.parse(op.body);
      const dto = await createReply(w.rp, { userId: authorId }, w.feedbackId, { body }, now);
      expect(dto.contentVersion).toBe(1);
      expect(w.rp.revisions).toEqual([
        ...before.replyRevisions,
        expect.objectContaining({ replyId: dto.id, version: 1, body: op.body }),
      ]);
      expect(snapshot(w).feedbackRevisions).toEqual(before.feedbackRevisions);
      return;
    }
    case "replyEdit":
    case "replyNoop": {
      const reply = w.rp.replies[op.replyIndex % Math.max(1, w.rp.replies.length)];
      if (reply === undefined) {
        unchanged();
        return;
      }
      const version = op.kind === "replyNoop" ? "current" : op.version;
      const body = op.kind === "replyNoop" ? reply.body : op.body;
      if (version === "missing") {
        expect(EditReplyInput.safeParse({ body }).success).toBe(false);
        unchanged();
        return;
      }
      const expectedVersion =
        version === "current"
          ? reply.contentVersion
          : staleVersion(reply.contentVersion, op.kind === "replyEdit" ? op.staleBy : 1);
      const input = EditReplyInput.parse({ body, expectedVersion });
      const result = await editReply(
        w.rp,
        { userId: authorId, archived: false },
        w.feedbackId,
        reply.id,
        input,
        now,
      );
      if (version === "stale") {
        expect(result.kind).toBe("conflict");
        unchanged();
        return;
      }
      if (body === reply.body) {
        expect(result.kind).toBe("unchanged");
        unchanged();
        return;
      }
      expect(result.kind).toBe("updated");
      const after = w.rp.replies.find((r) => r.id === reply.id);
      expect(after?.contentVersion).toBe(reply.contentVersion + 1);
      expect(after?.editedAt).toEqual(now);
      expect(w.rp.revisions).toEqual([
        ...before.replyRevisions,
        expect.objectContaining({ replyId: reply.id, version: reply.contentVersion + 1, body }),
      ]);
      expect(snapshot(w).feedbackRevisions).toEqual(before.feedbackRevisions);
      return;
    }
  }
}

describe("Property 17: Revision_History invariant over operation sequences", () => {
  it("keeps versions 1..contentVersion with the latest Revision equal to the content", async () => {
    await fc.assert(
      fc.asyncProperty(revisionOps, async (ops) => {
        let tick = 0;
        const clock = () => new Date(start + 1000 * tick);
        const fb = memoryFeedbackRepo(
          [{ id: projectId, baseUrl: `${site}/`, allowedOrigins: [site] }],
          { [authorId]: "Author" },
          clock,
        );
        const created = await createFeedback(
          fb,
          { userId: authorId, role: "Member", projectId },
          {
            pageUrl: `${site}/`,
            title: "a",
            body: "a",
            category: "Bug",
            priority: "Medium",
            anchor: anchorAt(0.5),
          },
        );
        const w: World = {
          fb,
          rp: memoryReplyRepo([created.id], { [authorId]: "Author" }),
          feedbackId: created.id,
        };
        expect(created.contentVersion).toBe(1);
        expectInvariant(w);

        for (const op of ops) {
          tick += 1;
          await apply(w, op, clock());
          expectInvariant(w);
        }
      }),
      { numRuns: 100 },
    );
  });
});
