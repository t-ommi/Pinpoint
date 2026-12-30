// Route tests for Markup on the Feedback endpoints (annotation-tools Req 6.1 to 6.4, 6.6, 14.3,
// 16.7, 20.5, 20.7). Requests run through the real `defineRoute` pipeline with real
// Review_Tokens for several Users; Memberships and Feedback come from in-memory stores. The
// `PATCH` tests follow the rows of the design's `PATCH` table, and the error tests the design's
// "API errors added" table.
import { parseAreaValue, parseGroupValue } from "@pinpoint/shared";
import type { Anchor, AreaErrorReason, GroupErrorReason } from "@pinpoint/shared";
import { describe, expect, it } from "vitest";
import { memoryFeedbackItemReader, memoryFeedbackRepo } from "../../../test/helpers/feedback-repo";
import { unlimitedRateLimiter } from "../../../test/helpers/rate-limiter";
import { fromDbRole } from "../enum-map";
import type { MembershipRow } from "../guard";
import { MAX_BODY_BYTES } from "../http";
import type { RouteDeps, RouteHandler } from "../http";
import { issueReviewToken } from "../review-token";
import { createFeedback } from "../services/feedback";
import { feedbackCollectionRoutes, feedbackItemRoutes } from "./feedback";

const secret = "feedback-markup-secret";
const appUrl = "https://app.example.test";
const projectId = "22222222-2222-4222-8222-222222222222";
const site = "https://site.example.test";
const created = new Date("2026-01-01T00:00:00Z");
const now = new Date("2026-01-02T03:04:05Z");

/** Users by name; `author` is a Reviewer who wrote the seeded Feedback. */
const users = {
  author: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  reviewer: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  member: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  owner: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
} as const;
type UserName = keyof typeof users;
const roles: Record<UserName, MembershipRow["role"]> = {
  author: "REVIEWER",
  reviewer: "REVIEWER",
  member: "MEMBER",
  owner: "OWNER",
};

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
const newAnchor: Anchor = { ...anchor, selector: "main > section.hero", tagName: "section" };

const area = {
  version: 1,
  box: [0.1, 0.2, 0.5, 0.3],
  shape: [[0.1, 0.2, 0.6, 0.2, 0.6, 0.5, 0.1, 0.5]],
  arrows: [[0.15, 0.45, 0.4, 0.25]],
};
/** An Arrow-only Area: empty painted shape (Req 15.8). */
const arrowArea = {
  version: 1,
  box: [0.2, 0.2, 0.3, 0.3],
  shape: [],
  arrows: [[0.2, 0.2, 0.5, 0.5]],
};
const group = {
  version: 1,
  items: [
    { anchor: { ...anchor, selector: "#a" }, area: null },
    { anchor: { ...anchor, selector: "#b" }, area },
  ],
};
const newGroup = {
  version: 1,
  items: [{ anchor: { ...anchor, selector: "#c" }, area: arrowArea }],
};

const mvpBody = {
  pageUrl: `${site}/pricing`,
  title: "Clipped",
  body: "Label cut off",
  category: "Bug",
  // Required, never None (feedback-improvements Req 5.6).
  priority: "High",
  anchor,
};

/** Five polygons of 64 vertices with long decimals: over the 8192-byte geometry limit. */
const oversizedShape = Array.from({ length: 5 }, (_, p) =>
  Array.from({ length: 128 }, (_, i) =>
    Number(`0.${String(p * 1000 + i).padStart(4, "0")}123456789`),
  ),
);

/** One fixture per Area_Parser reason a parsed request value can produce. */
const invalidAreas: [AreaErrorReason, unknown][] = [
  ["unsupported_version", { ...area, version: 2 }],
  ["unknown_field", { ...area, color: "red" }],
  ["invalid_field", { ...area, box: [0.1, 0.2, 0.5, 1.5] }],
  ["empty_area", { ...area, shape: [], arrows: [] }],
  ["too_large", { ...area, shape: oversizedShape }],
];

/** One fixture per Group_Parser reason; nested reasons come from a Group_Item's Area. */
const invalidGroups: [GroupErrorReason, unknown][] = [
  ["unsupported_version", { ...group, version: 2 }],
  ["unknown_field", { ...group, label: "x" }],
  ["invalid_field", { version: 1, items: [] }],
  ["empty_area", { version: 1, items: [{ anchor, area: { ...area, shape: [], arrows: [] } }] }],
  ["too_large", { version: 1, items: [{ anchor, area: { ...area, shape: oversizedShape } }] }],
];

/** A Group with `count` element Group_Items. */
function groupOf(count: number) {
  return {
    version: 1,
    items: Array.from({ length: count }, (_, i) => ({
      anchor: { ...anchor, selector: `#item-${i}`, stableAttributes: { id: `item-${i}` } },
      area: null,
    })),
  };
}

type Dto = Record<string, unknown> & { id: string };
type ErrorBody = { error: { code: string; message: string; fields?: string[]; current?: Dto } };

async function setup(options: { seed?: Record<string, unknown> } = {}) {
  const repo = memoryFeedbackRepo(
    [{ id: projectId, baseUrl: `${site}/`, allowedOrigins: [] }],
    { [users.author]: "Ada Author" },
    () => created,
  );
  const byId = new Map<string, MembershipRow["role"]>(
    (Object.keys(users) as UserName[]).map((name) => [users[name], roles[name]]),
  );
  const deps: Partial<RouteDeps> = {
    rateLimit: unlimitedRateLimiter,
    now: () => now,
    appUrl: () => appUrl,
    reviewTokenSecret: () => secret,
    readProjectOrigins: async (pid) =>
      pid === projectId ? { baseUrl: `${site}/`, allowedOrigins: [] } : null,
    readMembership: async (pid, uid) => {
      const role = byId.get(uid);
      return pid === projectId && role !== undefined
        ? { role, project: { id: projectId, archivedAt: null } }
        : null;
    },
    readResource: async (pid, kind, id) =>
      kind === "feedback" && repo.feedback.some((f) => f.id === id && f.page.projectId === pid),
    // The item guard of the feedback-improvements routes (Req 16.3).
    readItem: memoryFeedbackItemReader(repo),
    logError: () => undefined,
  };
  // Seeded through the service as the author: Area_Feedback with a Group by default.
  const feedback = await createFeedback(
    repo,
    { userId: users.author, projectId, role: fromDbRole(roles.author) },
    { ...mvpBody, area, group, ...options.seed } as Parameters<typeof createFeedback>[2],
  );
  repo.updates.length = 0;
  return {
    repo,
    feedback,
    collection: feedbackCollectionRoutes(repo, deps),
    item: feedbackItemRoutes(repo, deps),
  };
}
type Setup = Awaited<ReturnType<typeof setup>>;

async function send(
  handler: RouteHandler,
  method: string,
  path: string,
  params: Record<string, string>,
  user: UserName,
  body?: unknown,
) {
  const { token } = await issueReviewToken(users[user], projectId, now, { secret });
  const init: RequestInit = {
    method,
    headers: { authorization: `Bearer ${token}`, origin: site, "content-type": "application/json" },
  };
  if (body !== undefined) init.body = typeof body === "string" ? body : JSON.stringify(body);
  return handler(new Request(`${appUrl}/api/projects/${projectId}${path}`, init), {
    params: Promise.resolve(params),
  });
}

const post = (s: Setup, user: UserName, body: unknown) =>
  send(s.collection.POST, "POST", "/feedback", { projectId }, user, body);

const patch = (s: Setup, user: UserName, body: unknown, feedbackId = s.feedback.id) =>
  send(s.item.PATCH, "PATCH", `/feedback/${feedbackId}`, { projectId, feedbackId }, user, body);

/** The Feedback as `user` reads it, without the detail-only Reply count. */
async function read(s: Setup, user: UserName): Promise<Dto> {
  const res = await send(
    s.item.GET,
    "GET",
    `/feedback/${s.feedback.id}`,
    { projectId, feedbackId: s.feedback.id },
    user,
  );
  expect(res.status).toBe(200);
  const { replyCount: _replyCount, ...dto } = (await res.json()) as Dto;
  return dto as Dto;
}

const MVP_KEYS = [
  "id",
  "projectId",
  "pageId",
  "canonicalUrl",
  "authorId",
  "authorName",
  "title",
  "body",
  "category",
  "status",
  "anchor",
  "createdAt",
  "resolvedAt",
  // feedback-improvements fields (Req 2.6, 5, 11.5, 13.8).
  "priority",
  "environment",
  "pinNumber",
  "contentVersion",
  "editedAt",
];
const MARKUP_KEYS = ["area", "group", "markupVersion", "markupEditedAt", "canEditMarkup"];

describe("POST feedback with and without Markup (Req 6.1, 6.2, 16.14)", () => {
  it("creates Area_Feedback, Group_Feedback and both together", async () => {
    const s = await setup();
    for (const extra of [{ area }, { area: arrowArea }, { group }, { area, group }]) {
      const res = await post(s, "reviewer", { ...mvpBody, ...extra });
      expect(res.status).toBe(201);
      expect(await res.json()).toMatchObject({
        anchor,
        area: extra.area ?? null,
        group: extra.group ?? null,
        markupVersion: 1,
        markupEditedAt: null,
        canEditMarkup: true,
      });
    }
  });

  it("answers an mvp body with every mvp field and null Markup", async () => {
    const s = await setup();
    const res = await post(s, "reviewer", mvpBody);
    expect(res.status).toBe(201);
    const dto = (await res.json()) as Dto;
    expect(Object.keys(dto).sort()).toEqual([...MVP_KEYS, ...MARKUP_KEYS].sort());
    expect(dto).toMatchObject({
      authorId: users.reviewer,
      title: "Clipped",
      status: "Open",
      anchor,
      resolvedAt: null,
      area: null,
      group: null,
      markupVersion: 1,
      markupEditedAt: null,
    });
    expect(s.repo.created.at(-1)).not.toHaveProperty("area");
    expect(s.repo.created.at(-1)).not.toHaveProperty("groupItems");
  });
});

describe("invalid Area and Group values (Req 6.4, 16.13)", () => {
  it.each(invalidAreas)(
    "rejects an Area with reason %s on POST and PATCH",
    async (reason, value) => {
      expect(parseAreaValue(value)).toMatchObject({ ok: false, error: { reason } });
      const s = await setup();
      const before = structuredClone(s.repo.feedback);

      const created = await post(s, "author", { ...mvpBody, area: value });
      expect(created.status).toBe(400);
      expect(((await created.json()) as ErrorBody).error).toMatchObject({
        code: "invalid_area",
        fields: ["area"],
      });

      const patched = await patch(s, "author", {
        anchor: newAnchor,
        area: value,
        expectedMarkupVersion: 1,
      });
      expect(patched.status).toBe(400);
      expect(((await patched.json()) as ErrorBody).error).toMatchObject({
        code: "invalid_area",
        fields: ["area"],
      });
      expect(s.repo.feedback).toEqual(before);
      expect(s.repo.updates).toHaveLength(0);
    },
  );

  it.each(invalidGroups)(
    "rejects a Group with reason %s on POST and PATCH",
    async (reason, value) => {
      expect(parseGroupValue(value)).toMatchObject({ ok: false, error: { reason } });
      const s = await setup();
      const before = structuredClone(s.repo.feedback);

      const created = await post(s, "author", { ...mvpBody, area, group: value });
      expect(created.status).toBe(400);
      expect(((await created.json()) as ErrorBody).error).toMatchObject({
        code: "invalid_group",
        fields: ["group"],
      });

      const patched = await patch(s, "author", {
        anchor: newAnchor,
        area,
        group: value,
        expectedMarkupVersion: 1,
      });
      expect(patched.status).toBe(400);
      expect(((await patched.json()) as ErrorBody).error).toMatchObject({
        code: "invalid_group",
        fields: ["group"],
      });
      expect(s.repo.feedback).toEqual(before);
      expect(s.repo.updates).toHaveLength(0);
    },
  );
});

describe('PATCH table (design "PATCH feedback")', () => {
  it("`status`: a Member changes the Status and the Markup_Version stays", async () => {
    const s = await setup();
    const before = await read(s, "member");
    const res = await patch(s, "member", { status: "Resolved" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ...before,
      status: "Resolved",
      resolvedAt: now.toISOString(),
    });

    const reviewer = await patch(s, "reviewer", { status: "Open" });
    expect(reviewer.status).toBe(403);
    expect(((await reviewer.json()) as ErrorBody).error.code).toBe("forbidden");
  });

  it("`anchor` only (Legacy_Widget): a Reviewer reattaches, the Area is cleared, the Group kept", async () => {
    const s = await setup();
    const res = await patch(s, "reviewer", { anchor: newAnchor });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      anchor: newAnchor,
      area: null,
      group,
      markupVersion: 2,
      markupEditedAt: null,
      title: "Clipped",
      status: "Open",
    });
    expect(s.repo.updates[0]).not.toHaveProperty("expectedMarkupVersion");
  });

  it("`anchor`, `area: null`, version: a non-author Reviewer reattaches to an element", async () => {
    const s = await setup();
    const res = await patch(s, "reviewer", {
      anchor: newAnchor,
      area: null,
      expectedMarkupVersion: 1,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      anchor: newAnchor,
      area: null,
      group,
      markupVersion: 2,
      markupEditedAt: now.toISOString(),
      canEditMarkup: false,
    });
    expect(s.repo.updates[0]?.expectedMarkupVersion).toBe(1);
  });

  const markupBodies: [string, Record<string, unknown>, Record<string, unknown>][] = [
    ["a non-null `area`", { area: arrowArea }, { area: arrowArea, group }],
    ["a `group`", { area: null, group: newGroup }, { area: null, group: newGroup }],
    ["`group: null`", { area, group: null }, { area, group: null }],
  ];

  it.each(
    (["author", "owner", "member"] as const).flatMap((user) =>
      markupBodies.map(([name, body, result]) => [user, name, body, result] as const),
    ),
  )("`anchor` with Markup and version: %s may send %s", async (user, _name, body, result) => {
    const s = await setup();
    const res = await patch(s, user, { anchor: newAnchor, ...body, expectedMarkupVersion: 1 });
    expect(res.status).toBe(200);
    const dto = await res.json();
    expect(dto).toMatchObject({
      anchor: newAnchor,
      ...result,
      markupVersion: 2,
      markupEditedAt: now.toISOString(),
      canEditMarkup: true,
      title: "Clipped",
      body: "Label cut off",
      status: "Open",
      authorId: users.author,
    });
    expect(await read(s, user)).toEqual(dto);
  });

  it.each(markupBodies)(
    "`anchor` with Markup and version: a non-author Reviewer gets 403 for %s",
    async (_name, body) => {
      const s = await setup();
      const before = structuredClone(s.repo.feedback);
      const res = await patch(s, "reviewer", {
        anchor: newAnchor,
        ...body,
        expectedMarkupVersion: 1,
      });
      expect(res.status).toBe(403);
      expect(((await res.json()) as ErrorBody).error.code).toBe("forbidden");
      expect(s.repo.feedback).toEqual(before);
      expect(s.repo.updates).toHaveLength(0);
    },
  );

  it.each([
    ["`area` without `anchor`", { area, expectedMarkupVersion: 1 }, ["area"]],
    ["`group` without `anchor`", { group, expectedMarkupVersion: 1 }, ["group"]],
    ["`area: null` without `anchor`", { area: null, expectedMarkupVersion: 1 }, ["area"]],
    [
      "an invalid `area` without `anchor`",
      { area: { version: 2 }, expectedMarkupVersion: 1 },
      ["area"],
    ],
    ["`area` with `status` only", { status: "Open", area, expectedMarkupVersion: 1 }, ["area"]],
    ["`area` without a version", { anchor: newAnchor, area }, ["expectedMarkupVersion"]],
    ["`group` without a version", { anchor: newAnchor, group }, ["expectedMarkupVersion"]],
    [
      "`area: null` without a version",
      { anchor: newAnchor, area: null },
      ["expectedMarkupVersion"],
    ],
    [
      "a version of 0",
      { anchor: newAnchor, area, expectedMarkupVersion: 0 },
      ["expectedMarkupVersion"],
    ],
  ])("400 validation_failed for %s", async (_name, body, fields) => {
    const s = await setup();
    const before = structuredClone(s.repo.feedback);
    const res = await patch(s, "owner", body);
    expect(res.status).toBe(400);
    // A body with neither `status` nor `anchor` also names those two (the mvp rule).
    expect(((await res.json()) as ErrorBody).error).toMatchObject({
      code: "validation_failed",
      fields: expect.arrayContaining(fields),
    });
    expect(s.repo.feedback).toEqual(before);
    expect(s.repo.updates).toHaveLength(0);
  });
});

describe("reattach with `area` (Req 10.2, 10.3, 14.3)", () => {
  it("lets the author repaint the Primary_Item onto a new element", async () => {
    const s = await setup({ seed: { area: undefined, group: undefined } });
    expect(s.feedback.area).toBeNull();
    const res = await patch(s, "author", { anchor: newAnchor, area, expectedMarkupVersion: 1 });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      anchor: newAnchor,
      area,
      group: null,
      markupVersion: 2,
    });
    expect(s.repo.feedback[0]).toMatchObject({ anchor: newAnchor, area, markupVersion: 2 });
  });
});

describe("Markup_Conflict (Req 20.7)", () => {
  it("answers a stale version with 409 and the current Feedback, and changes nothing", async () => {
    const s = await setup();
    const first = await patch(s, "member", {
      anchor: newAnchor,
      area: arrowArea,
      expectedMarkupVersion: 1,
    });
    expect(first.status).toBe(200);
    const stored = structuredClone(s.repo.feedback);

    const res = await patch(s, "author", { anchor, area, group: null, expectedMarkupVersion: 1 });
    expect(res.status).toBe(409);
    const body = (await res.json()) as ErrorBody;
    expect(body).toEqual({
      error: {
        code: "markup_conflict",
        message: "Someone else changed this markup.",
        current: await read(s, "author"),
      },
    });
    expect(body.error.current).toMatchObject({
      anchor: newAnchor,
      area: arrowArea,
      group,
      markupVersion: 2,
      markupEditedAt: now.toISOString(),
      canEditMarkup: true,
    });
    expect(s.repo.feedback).toEqual(stored);
  });

  it("answers a version ahead of the stored one with 409 too", async () => {
    const s = await setup();
    const res = await patch(s, "reviewer", { anchor, area: null, expectedMarkupVersion: 5 });
    expect(res.status).toBe(409);
    const { error } = (await res.json()) as ErrorBody;
    expect(error.code).toBe("markup_conflict");
    expect(error.current).toEqual(await read(s, "reviewer"));
    expect(error.current?.markupVersion).toBe(1);
  });
});

describe("request size limit for Groups (Req 6.6, 16.7)", () => {
  /** The smallest Group whose request body is over the 64 KB limit. */
  function oversizedGroup(wrap: (g: unknown) => unknown) {
    let count = 100;
    while (JSON.stringify(wrap(groupOf(count))).length <= MAX_BODY_BYTES) count += 50;
    return groupOf(count);
  }

  it("accepts a large Group under the limit", async () => {
    const s = await setup();
    const large = groupOf(100);
    expect(JSON.stringify({ ...mvpBody, group: large }).length).toBeLessThan(MAX_BODY_BYTES);
    const res = await post(s, "reviewer", { ...mvpBody, group: large });
    expect(res.status).toBe(201);
    expect(((await res.json()) as Dto).group).toEqual(large);
  });

  it("answers an oversized Group with 413 payload_too_large on POST and writes nothing", async () => {
    const s = await setup();
    s.repo.created.length = 0;
    const transactions = s.repo.transactions;
    const big = oversizedGroup((g) => ({ ...mvpBody, group: g }));
    const res = await post(s, "reviewer", { ...mvpBody, group: big });
    expect(res.status).toBe(413);
    expect(((await res.json()) as ErrorBody).error.code).toBe("payload_too_large");
    expect(s.repo.transactions).toBe(transactions);
    expect(s.repo.created).toHaveLength(0);
  });

  it("answers an oversized Group with 413 on PATCH and writes nothing", async () => {
    const s = await setup();
    const before = structuredClone(s.repo.feedback);
    const wrap = (g: unknown) => ({ anchor, area, group: g, expectedMarkupVersion: 1 });
    const res = await patch(s, "author", wrap(oversizedGroup(wrap)));
    expect(res.status).toBe(413);
    expect(((await res.json()) as ErrorBody).error.code).toBe("payload_too_large");
    expect(s.repo.feedback).toEqual(before);
    expect(s.repo.updates).toHaveLength(0);
  });
});
