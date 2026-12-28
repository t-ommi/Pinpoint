// Unit tests for the Revision_History service (Req 12.3, 12.4, 12.12).
import { CATEGORIES } from "@pinpoint/shared";
import { describe, expect, it } from "vitest";
import {
  listFeedbackRevisions,
  listReplyRevisions,
  toRevisionDTO,
  type RevisionRepo,
  type RevisionRow,
} from "./revisions";

const feedbackId = "11111111-1111-4111-8111-111111111111";
const replyId = "22222222-2222-4222-8222-222222222222";

function feedbackRow(version: number, editor: string): RevisionRow {
  return {
    version,
    title: `Title v${version}`,
    body: `Body v${version}`,
    category: "ACCESSIBILITY",
    savedAt: new Date(Date.UTC(2026, 0, version)),
    editor: { name: editor },
  };
}

function replyRow(version: number, editor: string): RevisionRow {
  return {
    version,
    title: null,
    body: `Reply v${version}`,
    category: null,
    savedAt: new Date(Date.UTC(2026, 1, version)),
    editor: { name: editor },
  };
}

/** Returns rows in storage order (deliberately not version order) for the matching ID only. */
function memoryRepo(
  byFeedback: Record<string, RevisionRow[]>,
  byReply: Record<string, RevisionRow[]>,
): RevisionRepo {
  return {
    async listFeedbackRevisions(id) {
      return byFeedback[id] ?? [];
    },
    async listReplyRevisions(id) {
      return byReply[id] ?? [];
    },
  };
}

describe("toRevisionDTO", () => {
  it("maps a Feedback Revision with title, Category label, editor name and ISO time", () => {
    expect(toRevisionDTO(feedbackRow(2, "Ada"))).toEqual({
      version: 2,
      title: "Title v2",
      body: "Body v2",
      category: CATEGORIES[3],
      editorName: "Ada",
      savedAt: "2026-01-02T00:00:00.000Z",
    });
  });

  it("omits title and category for a Reply Revision", () => {
    const dto = toRevisionDTO(replyRow(1, "Grace"));
    expect(dto).toEqual({
      version: 1,
      body: "Reply v1",
      editorName: "Grace",
      savedAt: "2026-02-01T00:00:00.000Z",
    });
    expect("title" in dto).toBe(false);
    expect("category" in dto).toBe(false);
  });
});

describe("listFeedbackRevisions", () => {
  it("returns the Feedback's Revisions ordered by version ascending", async () => {
    const repo = memoryRepo(
      { [feedbackId]: [feedbackRow(3, "Ada"), feedbackRow(1, "Linus"), feedbackRow(2, "Grace")] },
      {},
    );
    const result = await listFeedbackRevisions(repo, feedbackId);
    expect(result.map((r) => r.version)).toEqual([1, 2, 3]);
    expect(result.map((r) => r.editorName)).toEqual(["Linus", "Grace", "Ada"]);
  });

  it("returns an empty list when the Feedback has no Revisions", async () => {
    expect(await listFeedbackRevisions(memoryRepo({}, {}), feedbackId)).toEqual([]);
  });
});

describe("listReplyRevisions", () => {
  it("returns the Reply's Revisions ordered by version ascending without title or category", async () => {
    const repo = memoryRepo({}, { [replyId]: [replyRow(2, "Ada"), replyRow(1, "Grace")] });
    const result = await listReplyRevisions(repo, replyId);
    expect(result.map((r) => r.version)).toEqual([1, 2]);
    expect(result.every((r) => r.title === undefined && r.category === undefined)).toBe(true);
  });
});
