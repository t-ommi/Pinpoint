// Unit tests for the Markup `PATCH` (annotation-tools Req 10.2, 10.3, 10.5, 16.12, 17.9, 17.10,
// 20.3 to 20.8): the operation mapping, the `canEditMarkup` check after the 404, the anchor-only
// rule, the Markup_Version increment and `markupEditedAt`, and the version check with its 409.
import { parseAreaValue, parseGroupValue } from "@pinpoint/shared";
import type { Anchor, AreaV1, GroupV1, Role } from "@pinpoint/shared";
import { describe, expect, it } from "vitest";
import { memoryFeedbackRepo } from "../../../test/helpers/feedback-repo";
import { Forbidden, MarkupConflict, NotFound } from "../errors";
import { operationForPatch, patchFeedback, toFeedbackDTO } from "./feedback";
import type { FeedbackRow, TriagePatchRequest } from "./feedback";

const authorId = "11111111-1111-4111-8111-111111111111";
const otherId = "44444444-4444-4444-8444-444444444444";
const projectId = "22222222-2222-4222-8222-222222222222";
const pageId = "33333333-3333-4333-8333-333333333333";
const feedbackId = "55555555-5555-4555-8555-555555555555";
const site = "https://site.example.test";
const now = new Date("2026-06-01T12:00:00Z");
const editedBefore = new Date("2026-05-20T10:30:00Z");

const anchor: Anchor = {
  version: 1,
  tagName: "section",
  selector: "#hero",
  stableAttributes: { id: "hero" },
  ariaLabel: null,
  textExcerpt: "Welcome",
  relativeX: 0.5,
  relativeY: 0.5,
  viewportWidth: 1280,
  viewportHeight: 800,
};
const newAnchor: Anchor = { ...anchor, selector: "#pricing", stableAttributes: { id: "pricing" } };

function parsedArea(value: unknown): AreaV1 {
  const result = parseAreaValue(value);
  if (!result.ok) throw new Error(`test Area is invalid: ${result.error.reason}`);
  return result.value;
}
function parsedGroup(value: unknown): GroupV1 {
  const result = parseGroupValue(value);
  if (!result.ok) throw new Error(`test Group is invalid: ${result.error.reason}`);
  return result.value;
}

const storedArea = parsedArea({
  version: 1,
  box: [0.1, 0.2, 0.5, 0.3],
  shape: [[0.1, 0.2, 0.6, 0.2, 0.6, 0.5, 0.1, 0.5]],
  arrows: [],
});
const newArea = parsedArea({
  version: 1,
  box: [0, 0, 1, 1],
  shape: [],
  arrows: [[0.1, 0.1, 0.9, 0.9]],
});
const storedGroup = parsedGroup({ version: 1, items: [{ anchor, area: null }] });
const newGroup = parsedGroup({
  version: 1,
  items: [
    { anchor: newAnchor, area: null },
    { anchor, area: storedArea },
  ],
});

/** Area_Feedback with Group_Items at Markup_Version 3. */
const storedRow: FeedbackRow = {
  id: feedbackId,
  pageId,
  authorId,
  title: "Hero spacing",
  body: "Too much padding.",
  category: "DESIGN",
  status: "OPEN",
  anchor,
  createdAt: new Date("2026-05-01T08:00:00Z"),
  resolvedAt: null,
  priority: "NONE",
  environment: null,
  pinNumber: 1,
  contentVersion: 1,
  editedAt: null,
  area: storedArea,
  groupItems: storedGroup,
  markupVersion: 3,
  markupEditedAt: editedBefore,
  page: { projectId, canonicalUrl: `${site}/` },
  author: { name: "Ada Author" },
};

function setup() {
  const repo = memoryFeedbackRepo([{ id: projectId, baseUrl: `${site}/`, allowedOrigins: [] }]);
  repo.pages.push({ id: pageId, projectId, canonicalUrl: `${site}/` });
  repo.feedback.push(structuredClone(storedRow));
  return repo;
}

function patchAs(
  repo: ReturnType<typeof setup>,
  input: TriagePatchRequest,
  role: Role,
  userId = otherId,
  id = feedbackId,
) {
  return patchFeedback(repo, projectId, id, input, now, { userId, role, archived: false });
}

describe("operationForPatch with Markup keys", () => {
  it("maps area or group without status to feedback.reattach", () => {
    expect(operationForPatch({ anchor, area: newArea })).toBe("feedback.reattach");
    expect(operationForPatch({ anchor, area: null })).toBe("feedback.reattach");
    expect(operationForPatch({ anchor, group: null })).toBe("feedback.reattach");
    expect(operationForPatch({ anchor, area: newArea, group: newGroup })).toBe("feedback.reattach");
    expect(operationForPatch({ status: "Resolved", anchor, area: newArea })).toBe(
      "feedback.status",
    );
  });
});

describe("patchFeedback Markup writes", () => {
  it("anchor only clears the Area, keeps Group_Items and markupEditedAt, increases the version", async () => {
    const repo = setup();
    const dto = await patchAs(repo, { anchor: newAnchor }, "Reviewer");
    expect(repo.feedback[0]).toMatchObject({
      anchor: newAnchor,
      area: null,
      groupItems: storedGroup,
      markupVersion: 4,
      markupEditedAt: editedBefore,
      status: "OPEN",
    });
    expect(dto).toMatchObject({ area: null, group: storedGroup, markupVersion: 4 });
  });

  it("anchor with area: null is open to a Reviewer and sets markupEditedAt", async () => {
    const repo = setup();
    const dto = await patchAs(
      repo,
      { anchor: newAnchor, area: null, expectedMarkupVersion: 3 },
      "Reviewer",
    );
    expect(repo.feedback[0]).toMatchObject({
      anchor: newAnchor,
      area: null,
      groupItems: storedGroup,
      markupVersion: 4,
      markupEditedAt: now,
    });
    expect(dto.markupEditedAt).toBe(now.toISOString());
  });

  it.each<[Role, string]>([
    ["Member", otherId],
    ["Owner", otherId],
    ["Reviewer", authorId],
  ])("a %s (user %s) replaces anchor, area and group in one write", async (role, userId) => {
    const repo = setup();
    await patchAs(
      repo,
      { anchor: newAnchor, area: newArea, group: newGroup, expectedMarkupVersion: 3 },
      role,
      userId,
    );
    expect(repo.updates).toHaveLength(1);
    expect(repo.updates[0]?.expectedMarkupVersion).toBe(3);
    const {
      anchor: a,
      area,
      groupItems,
      markupVersion,
      markupEditedAt,
      ...rest
    } = repo.feedback[0] as FeedbackRow;
    expect({ a, area, groupItems, markupVersion, markupEditedAt }).toEqual({
      a: newAnchor,
      area: newArea,
      groupItems: newGroup,
      markupVersion: 4,
      markupEditedAt: now,
    });
    // Title, body, Category, Status, author and timestamps are unchanged (Req 17.10).
    const {
      anchor: _a,
      area: _r,
      groupItems: _g,
      markupVersion: _v,
      markupEditedAt: _e,
      ...kept
    } = storedRow;
    expect(rest).toEqual(kept);
  });

  it("group: null removes the Group_Items and keeps the given Area", async () => {
    const repo = setup();
    await patchAs(
      repo,
      { anchor: newAnchor, area: newArea, group: null, expectedMarkupVersion: 3 },
      "Member",
    );
    expect(repo.feedback[0]).toMatchObject({ area: newArea, groupItems: null, markupVersion: 4 });
  });

  it("a Status-only change leaves the Markup fields alone and sends no version", async () => {
    const repo = setup();
    const dto = await patchAs(repo, { status: "Resolved" }, "Member");
    expect(repo.feedback[0]).toMatchObject({
      status: "RESOLVED",
      resolvedAt: now,
      anchor,
      area: storedArea,
      groupItems: storedGroup,
      markupVersion: 3,
      markupEditedAt: editedBefore,
    });
    expect(repo.updates[0]).not.toHaveProperty("expectedMarkupVersion");
    expect(dto.markupVersion).toBe(3);
  });
});

describe("patchFeedback Markup permission", () => {
  it.each<[string, TriagePatchRequest]>([
    ["a non-null area", { anchor: newAnchor, area: newArea, expectedMarkupVersion: 3 }],
    ["group: null", { anchor: newAnchor, area: null, group: null, expectedMarkupVersion: 3 }],
    ["a group", { anchor: newAnchor, group: newGroup, expectedMarkupVersion: 3 }],
  ])(
    "returns 403 to a Reviewer who is not the author for %s and writes nothing",
    async (_, input) => {
      const repo = setup();
      await expect(patchAs(repo, input, "Reviewer")).rejects.toBeInstanceOf(Forbidden);
      expect(repo.updates).toEqual([]);
      expect(repo.feedback[0]).toEqual(storedRow);
    },
  );

  it("returns 404 before 403 for a missing Feedback", async () => {
    const repo = setup();
    const missing = "66666666-6666-4666-8666-666666666666";
    await expect(
      patchAs(
        repo,
        { anchor: newAnchor, area: newArea, expectedMarkupVersion: 3 },
        "Reviewer",
        otherId,
        missing,
      ),
    ).rejects.toBeInstanceOf(NotFound);
  });
});

describe("patchFeedback version check", () => {
  it("a stale expectedMarkupVersion is a MarkupConflict carrying the stored Feedback", async () => {
    const repo = setup();
    const viewer = { userId: otherId, role: "Member" } as const;
    const error = await patchAs(
      repo,
      { anchor: newAnchor, area: newArea, expectedMarkupVersion: 2 },
      viewer.role,
    ).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(MarkupConflict);
    expect((error as MarkupConflict).status).toBe(409);
    expect((error as MarkupConflict).current).toEqual(toFeedbackDTO(storedRow, viewer));
    // The version was in the write condition, and nothing changed.
    expect(repo.updates.map((u) => u.expectedMarkupVersion)).toEqual([2]);
    expect(repo.feedback[0]).toEqual(storedRow);
  });

  it("the second of two writes with the same version conflicts with the first one's result", async () => {
    const repo = setup();
    const input = { anchor: newAnchor, area: newArea, expectedMarkupVersion: 3 };
    await patchAs(repo, input, "Member");
    const error = await patchAs(repo, { ...input, area: null }, "Member").catch(
      (err: unknown) => err,
    );
    expect(error).toBeInstanceOf(MarkupConflict);
    expect((error as MarkupConflict).current).toMatchObject({ area: newArea, markupVersion: 4 });
    expect(repo.feedback[0]).toMatchObject({ area: newArea, markupVersion: 4 });
  });
});
