// Unit tests for the annotation-tools DTO fields and API errors (annotation-tools Req 6.5, 6.7,
// 17.10, 20.2, 20.7): `toFeedbackDTO` adds the Markup fields and `canEditMarkup` for the viewer,
// GET responses compute `canEditMarkup` from the principal and Membership, and the new errors
// have the documented bodies, with `current` only on `markup_conflict`.
import { ROLES } from "@pinpoint/shared";
import type { Anchor, FeedbackDTO, Role } from "@pinpoint/shared";
import { describe, expect, it } from "vitest";
import { memoryFeedbackItemReader, memoryFeedbackRepo } from "../../../test/helpers/feedback-repo";
import { unlimitedRateLimiter } from "../../../test/helpers/rate-limiter";
import { toDbRole } from "../enum-map";
import { InvalidAreaError, InvalidGroupError, MarkupConflict, StatusConflict } from "../errors";
import { toErrorResponse } from "../http";
import type { RouteDeps } from "../http";
import { issueReviewToken } from "../review-token";
import { feedbackItemRoutes } from "../routes/feedback";
import { toFeedbackDTO } from "./feedback";
import type { FeedbackRow } from "./feedback";

const secret = "feedback-dto-secret";
const appUrl = "https://app.example.test";
const authorId = "11111111-1111-4111-8111-111111111111";
const otherId = "44444444-4444-4444-8444-444444444444";
const projectId = "22222222-2222-4222-8222-222222222222";
const pageId = "33333333-3333-4333-8333-333333333333";
const feedbackId = "55555555-5555-4555-8555-555555555555";
const site = "https://site.example.test";
const now = new Date("2026-06-01T12:00:00Z");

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
const area = {
  version: 1,
  box: [0.1, 0.2, 0.5, 0.3],
  shape: [[0.1, 0.2, 0.6, 0.2, 0.6, 0.5, 0.1, 0.5]],
  arrows: [],
};
const groupItems = { version: 1, items: [{ anchor, area: null }] };

/** An mvp row: the migration defaults for every Markup column. */
const mvpRow: FeedbackRow = {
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
  area: null,
  groupItems: null,
  markupVersion: 1,
  markupEditedAt: null,
  page: { projectId, canonicalUrl: `${site}/` },
  author: { name: "Ada Author" },
};

const markupRow: FeedbackRow = {
  ...mvpRow,
  area,
  groupItems,
  markupVersion: 4,
  markupEditedAt: new Date("2026-05-20T10:30:00Z"),
};

describe("toFeedbackDTO", () => {
  it("keeps every mvp field and sends the Markup fields as null or 1 for an mvp row", () => {
    const dto = toFeedbackDTO(mvpRow, { userId: authorId, role: "Reviewer" });
    expect(dto).toEqual({
      id: feedbackId,
      projectId,
      pageId,
      canonicalUrl: `${site}/`,
      authorId,
      authorName: "Ada Author",
      title: "Hero spacing",
      body: "Too much padding.",
      category: "Design",
      status: "Open",
      anchor,
      createdAt: "2026-05-01T08:00:00.000Z",
      resolvedAt: null,
      priority: "None",
      environment: null,
      pinNumber: 1,
      contentVersion: 1,
      editedAt: null,
      area: null,
      group: null,
      markupVersion: 1,
      markupEditedAt: null,
      canEditMarkup: true,
    } satisfies FeedbackDTO);
    // The keys survive JSON, so clients see explicit nulls rather than missing fields.
    expect(Object.keys(JSON.parse(JSON.stringify(dto)) as object)).toEqual(
      expect.arrayContaining(["area", "group", "markupVersion", "markupEditedAt", "canEditMarkup"]),
    );
  });

  it("maps area, groupItems as group, markupVersion and markupEditedAt as an ISO string", () => {
    const dto = toFeedbackDTO(markupRow, { userId: authorId, role: "Owner" });
    expect(dto.area).toEqual(area);
    expect(dto.group).toEqual(groupItems);
    expect(dto).not.toHaveProperty("groupItems");
    expect(dto.markupVersion).toBe(4);
    expect(dto.markupEditedAt).toBe("2026-05-20T10:30:00.000Z");
  });

  it.each<[Role, boolean, boolean]>([
    ["Owner", false, true],
    ["Member", false, true],
    ["Reviewer", false, false],
    ["Owner", true, true],
    ["Member", true, true],
    ["Reviewer", true, true],
  ])("canEditMarkup for a %s (author: %s) is %s", (role, isAuthor, expected) => {
    const viewer = { userId: isAuthor ? authorId : otherId, role };
    expect(toFeedbackDTO(markupRow, viewer).canEditMarkup).toBe(expected);
  });
});

describe("GET /feedback/:feedbackId computes canEditMarkup for the principal", () => {
  async function getAs(userId: string, role: Role): Promise<FeedbackDTO> {
    const repo = memoryFeedbackRepo([{ id: projectId, baseUrl: `${site}/`, allowedOrigins: [] }]);
    repo.pages.push({ id: pageId, projectId, canonicalUrl: `${site}/` });
    repo.feedback.push(structuredClone(markupRow));
    const deps: Partial<RouteDeps> = {
      rateLimit: unlimitedRateLimiter,
      now: () => now,
      appUrl: () => appUrl,
      reviewTokenSecret: () => secret,
      readProjectOrigins: async (pid) =>
        pid === projectId ? { baseUrl: `${site}/`, allowedOrigins: [] } : null,
      readMembership: async (pid, uid) =>
        pid === projectId && uid === userId
          ? { role: toDbRole(role), project: { id: projectId, archivedAt: null } }
          : null,
      readResource: async (pid, kind, id) =>
        kind === "feedback" && repo.feedback.some((f) => f.id === id && f.page.projectId === pid),
      // The item guard of the feedback-improvements routes (Req 16.3).
      readItem: memoryFeedbackItemReader(repo),
      logError: () => undefined,
    };
    const { GET } = feedbackItemRoutes(repo, deps);
    const { token } = await issueReviewToken(userId, projectId, now, { secret });
    const res = await GET(
      new Request(`${appUrl}/api/projects/${projectId}/feedback/${feedbackId}`, {
        headers: { authorization: `Bearer ${token}`, origin: site },
      }),
      { params: Promise.resolve({ projectId, feedbackId }) },
    );
    expect(res.status).toBe(200);
    return (await res.json()) as FeedbackDTO;
  }

  it.each(ROLES)("returns the Markup fields to a %s who is not the author", async (role) => {
    const dto = await getAs(otherId, role);
    expect(dto).toMatchObject({
      area,
      group: groupItems,
      markupVersion: 4,
      markupEditedAt: "2026-05-20T10:30:00.000Z",
      canEditMarkup: role !== "Reviewer",
      replyCount: 0,
    });
  });

  it("lets the author edit Markup with the Reviewer Role", async () => {
    expect((await getAs(authorId, "Reviewer")).canEditMarkup).toBe(true);
  });
});

describe("annotation-tools API errors", () => {
  it.each([
    [new InvalidAreaError(), "invalid_area", ["area"]],
    [new InvalidGroupError(), "invalid_group", ["group"]],
  ])("%s is a 400 naming its field", async (err, code, fields) => {
    const res = toErrorResponse(err);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: Record<string, unknown> };
    expect(body.error).toEqual({ code, message: err.publicMessage, fields });
  });

  it("MarkupConflict is a 409 that carries the current Feedback", async () => {
    const current = toFeedbackDTO(markupRow, { userId: otherId, role: "Member" });
    const res = toErrorResponse(new MarkupConflict(current));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: {
        code: "markup_conflict",
        message: "Someone else changed this markup.",
        current: JSON.parse(JSON.stringify(current)) as unknown,
      },
    });
  });

  it("sends current only with markup_conflict", async () => {
    const body = (await toErrorResponse(new StatusConflict()).json()) as {
      error: Record<string, unknown>;
    };
    expect(body.error).not.toHaveProperty("current");
  });
});
