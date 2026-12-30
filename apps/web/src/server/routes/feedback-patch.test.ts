// Unit tests for `PATCH /api/projects/:projectId/feedback/:feedbackId` and its pure helpers
// (Req 20.1 to 20.5, 20.7, 20.8, 28.5, 28.8). Requests run through the real `defineRoute`
// pipeline with a real Review_Token; Memberships and Feedback come from in-memory stores.
import { STATUSES } from "@pinpoint/shared";
import type { Anchor } from "@pinpoint/shared";
import { describe, expect, it } from "vitest";
import { memoryFeedbackItemReader, memoryFeedbackRepo } from "../../../test/helpers/feedback-repo";
import { fromDbRole } from "../enum-map";
import type { MembershipRow } from "../guard";
import type { RouteDeps } from "../http";
import { unlimitedRateLimiter } from "../../../test/helpers/rate-limiter";
import { issueReviewToken } from "../review-token";
import {
  applyContentEdit,
  applyReattach,
  applyStatusChange,
  createFeedback,
  minRoleForPatch,
  operationForPatch,
} from "../services/feedback";
import { feedbackItemRoutes } from "./feedback";

const secret = "feedback-patch-secret";
const appUrl = "https://app.example.test";
const userId = "11111111-1111-4111-8111-111111111111";
const projectId = "22222222-2222-4222-8222-222222222222";
const site = "https://site.example.test";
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
const newAnchor: Anchor = { ...anchor, selector: "main > a.signup", relativeX: 0.1 };
const IN_PROGRESS = STATUSES[1];

/** A second User; `setup` gives them `otherRole` when set. */
const otherId = "33333333-3333-4333-8333-333333333333";

async function setup(
  role: MembershipRow["role"] = "MEMBER",
  options: { archived?: boolean; otherRole?: MembershipRow["role"] } = {},
) {
  const repo = memoryFeedbackRepo(
    [{ id: projectId, baseUrl: `${site}/`, allowedOrigins: [] }],
    { [userId]: "Mia Member" },
    () => created,
  );
  const roles: Record<string, MembershipRow["role"] | undefined> = {
    [userId]: role,
    [otherId]: options.otherRole,
  };
  const deps: Partial<RouteDeps> = {
    rateLimit: unlimitedRateLimiter,
    now: () => now,
    appUrl: () => appUrl,
    reviewTokenSecret: () => secret,
    readProjectOrigins: async (pid) =>
      pid === projectId ? { baseUrl: `${site}/`, allowedOrigins: [] } : null,
    readMembership: async (pid, uid) => {
      const r = pid === projectId ? roles[uid] : undefined;
      return r === undefined
        ? null
        : { role: r, project: { id: projectId, archivedAt: options.archived ? created : null } };
    },
    readResource: async (pid, kind, id) =>
      kind === "feedback" && repo.feedback.some((f) => f.id === id && f.page.projectId === pid),
    readItem: memoryFeedbackItemReader(repo),
    logError: () => undefined,
  };
  const feedback = await createFeedback(
    repo,
    { userId, projectId, role: fromDbRole(role) },
    {
      pageUrl: `${site}/pricing`,
      title: "Clipped",
      body: "Label cut off",
      category: "Bug",
      priority: "Medium",
      anchor,
    },
  );
  return { repo, feedback, routes: feedbackItemRoutes(repo, deps) };
}

async function patch(
  handler: Awaited<ReturnType<typeof setup>>["routes"]["PATCH"],
  feedbackId: string,
  body: unknown,
  caller: string = userId,
) {
  const { token } = await issueReviewToken(caller, projectId, now, { secret });
  const req = new Request(`${appUrl}/api/projects/${projectId}/feedback/${feedbackId}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${token}`, origin: site, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return handler(req, { params: Promise.resolve({ projectId, feedbackId }) });
}

async function errorOf(res: Response) {
  return ((await res.json()) as { error: { code: string; fields?: string[] } }).error;
}

type Dto = { status: string; resolvedAt: string | null; anchor: unknown; title: string };

describe("PATCH feedback: Status changes", () => {
  it("resolves with the request time and reopens with a null resolved timestamp", async () => {
    const { repo, feedback, routes } = await setup("MEMBER");
    const resolved = await patch(routes.PATCH, feedback.id, { status: "Resolved" });
    expect(resolved.status).toBe(200);
    expect(resolved.headers.get("access-control-allow-origin")).toBe(site);
    expect(await resolved.json()).toMatchObject({
      status: "Resolved",
      resolvedAt: now.toISOString(),
    });
    expect(repo.updates[0]?.expectedStatus).toBe("OPEN");

    const reopened = await patch(routes.PATCH, feedback.id, { status: IN_PROGRESS });
    expect(reopened.status).toBe(200);
    expect(await reopened.json()).toMatchObject({ status: IN_PROGRESS, resolvedAt: null });
    expect(repo.feedback[0]).toMatchObject({ status: "IN_PROGRESS", resolvedAt: null });
  });

  it("returns the Feedback unchanged, without a write, for the current Status", async () => {
    const { repo, feedback, routes } = await setup("OWNER");
    const res = await patch(routes.PATCH, feedback.id, { status: "Open" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(feedback);
    expect(repo.updates).toHaveLength(0);
  });

  it("rejects a Reviewer sending status with 403 and leaves the Feedback unchanged", async () => {
    const { repo, feedback, routes } = await setup("REVIEWER");
    const before = structuredClone(repo.feedback);
    for (const body of [{ status: "Resolved" }, { status: "Resolved", anchor: newAnchor }]) {
      const res = await patch(routes.PATCH, feedback.id, body);
      expect(res.status).toBe(403);
      expect((await errorOf(res)).code).toBe("forbidden");
    }
    expect(repo.feedback).toEqual(before);
    expect(repo.updates).toHaveLength(0);
  });

  it.each([["Done"], ["open"], ["resolved "], [null], [1]])(
    "rejects status %j with 400 naming status",
    async (status) => {
      const { repo, feedback, routes } = await setup("MEMBER");
      const res = await patch(routes.PATCH, feedback.id, { status });
      expect(res.status).toBe(400);
      expect(await errorOf(res)).toMatchObject({ code: "validation_failed", fields: ["status"] });
      expect(repo.updates).toHaveLength(0);
    },
  );

  it("returns 409 and writes nothing when the Status changed concurrently", async () => {
    const { repo, feedback, routes } = await setup("MEMBER");
    const read = repo.findFeedback.bind(repo);
    repo.findFeedback = async (pid, fid) => {
      const row = await read(pid, fid);
      // Another request changes the Status after this request read it.
      const stored = repo.feedback[0];
      if (stored) stored.status = "IN_PROGRESS";
      return row;
    };
    const res = await patch(routes.PATCH, feedback.id, { status: "Resolved" });
    expect(res.status).toBe(409);
    expect((await errorOf(res)).code).toBe("status_conflict");
    expect(repo.feedback[0]).toMatchObject({ status: "IN_PROGRESS", resolvedAt: null });
  });
});

describe("PATCH feedback: reattach", () => {
  it("lets a Reviewer replace only the Anchor", async () => {
    const { repo, feedback, routes } = await setup("REVIEWER");
    const res = await patch(routes.PATCH, feedback.id, { anchor: newAnchor });
    expect(res.status).toBe(200);
    // Every mvp field is unchanged; writing the Anchor increases the Markup_Version
    // (annotation-tools Req 10.5, 20.3).
    expect(await res.json()).toEqual({
      ...feedback,
      anchor: newAnchor,
      markupVersion: (feedback.markupVersion ?? 1) + 1,
    });
    expect(repo.updates).toEqual([
      { feedbackId: feedback.id, expectedStatus: null, update: { anchor: newAnchor } },
    ]);
  });

  it("applies a Status change and an Anchor together for a Member", async () => {
    const { feedback, routes } = await setup("MEMBER");
    const res = await patch(routes.PATCH, feedback.id, { status: "Resolved", anchor: newAnchor });
    expect(res.status).toBe(200);
    expect((await res.json()) as Dto).toMatchObject({
      status: "Resolved",
      resolvedAt: now.toISOString(),
      anchor: newAnchor,
    });
  });

  it.each([
    ["out of range", { ...anchor, relativeX: 2 }],
    ["version 2", { ...anchor, version: 2 }],
    ["a string", "#cta"],
    ["null", null],
  ])("rejects an Anchor that is %s with 400 and keeps the stored Anchor", async (_n, value) => {
    const { repo, feedback, routes } = await setup("REVIEWER");
    const res = await patch(routes.PATCH, feedback.id, { anchor: value });
    expect(res.status).toBe(400);
    expect((await errorOf(res)).fields).toEqual(["anchor"]);
    expect(repo.feedback[0]?.anchor).toEqual(anchor);
    expect(repo.updates).toHaveLength(0);
  });

  it("rejects an empty body and unknown keys with 400", async () => {
    const { feedback, routes } = await setup("MEMBER");
    const empty = await patch(routes.PATCH, feedback.id, {});
    expect(empty.status).toBe(400);
    expect((await errorOf(empty)).fields).toEqual(expect.arrayContaining(["status", "anchor"]));
    const unknown = await patch(routes.PATCH, feedback.id, { anchor: newAnchor, color: "red" });
    expect(unknown.status).toBe(400);
    expect((await errorOf(unknown)).fields).toEqual(["color"]);
  });

  it("rejects a body mixing an Anchor with a content field, naming every offending field", async () => {
    const { repo, feedback, routes } = await setup("MEMBER");
    const mixed = await patch(routes.PATCH, feedback.id, { anchor: newAnchor, title: "x" });
    expect(mixed.status).toBe(400);
    // The mixed keys, plus the Content_Edit fields the body is missing.
    expect([...((await errorOf(mixed)).fields ?? [])].sort()).toEqual(
      ["anchor", "body", "category", "expectedVersion", "title"].sort(),
    );
    expect(repo.updates).toHaveLength(0);
    expect(repo.contentUpdates).toHaveLength(0);
  });
});

describe("PATCH feedback: guard", () => {
  it.each([
    ["a Status change", { status: "Resolved" }],
    ["a reattach", { anchor: newAnchor }],
  ])("rejects %s on an archived Project with 409", async (_name, body) => {
    const { repo, feedback, routes } = await setup("OWNER", { archived: true });
    const res = await patch(routes.PATCH, feedback.id, body);
    expect(res.status).toBe(409);
    expect((await errorOf(res)).code).toBe("project_archived");
    expect(repo.updates).toHaveLength(0);
  });

  it("returns the Not_Found_Response for an unknown Feedback", async () => {
    const { routes } = await setup("MEMBER");
    const res = await patch(routes.PATCH, "66666666-6666-4666-8666-666666666666", {
      status: "Resolved",
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: { code: "not_found", message: "Not found" } });
  });
});

type FullDto = Dto & {
  body: string;
  category: string;
  priority: string;
  contentVersion: number;
  editedAt: string | null;
};

describe("PATCH feedback: Priority (Req 6.1 to 6.4)", () => {
  it("saves a Priority from a Member and leaves Content_Version and history alone", async () => {
    const { repo, feedback, routes } = await setup("MEMBER");
    const res = await patch(routes.PATCH, feedback.id, { priority: "Urgent" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ...feedback, priority: "Urgent" });
    expect(repo.feedback[0]).toMatchObject({
      priority: "URGENT",
      contentVersion: 1,
      editedAt: null,
    });
    expect(repo.revisions).toHaveLength(1);
    expect(repo.contentUpdates).toHaveLength(0);
  });

  it("lets the Item_Author change Priority as a Reviewer, and an Owner who is not the author", async () => {
    const author = await setup("REVIEWER", { otherRole: "OWNER" });
    const own = await patch(author.routes.PATCH, author.feedback.id, { priority: "Low" });
    expect(own.status).toBe(200);
    const byOwner = await patch(
      author.routes.PATCH,
      author.feedback.id,
      { priority: "High" },
      otherId,
    );
    expect(byOwner.status).toBe(200);
    expect(author.repo.feedback[0]?.priority).toBe("HIGH");
  });

  it("rejects a Reviewer who is not the author with 403 and changes nothing", async () => {
    const { repo, feedback, routes } = await setup("MEMBER", { otherRole: "REVIEWER" });
    const before = structuredClone(repo.feedback);
    for (const body of [{ priority: "High" }, { priority: "High", anchor: newAnchor }]) {
      const res = await patch(routes.PATCH, feedback.id, body, otherId);
      expect(res.status).toBe(403);
      expect((await errorOf(res)).code).toBe("forbidden");
    }
    expect(repo.feedback).toEqual(before);
    expect(repo.updates).toHaveLength(0);
  });

  it.each([["None"], ["urgent"], [3]])(
    "rejects priority %j with 400 naming priority",
    async (priority) => {
      const { repo, feedback, routes } = await setup("OWNER");
      const res = await patch(routes.PATCH, feedback.id, { priority });
      expect(res.status).toBe(400);
      expect(await errorOf(res)).toMatchObject({ code: "validation_failed", fields: ["priority"] });
      expect(repo.updates).toHaveLength(0);
    },
  );

  it("does not write when the Priority is unchanged", async () => {
    const { repo, feedback, routes } = await setup("MEMBER");
    const res = await patch(routes.PATCH, feedback.id, { priority: "Medium" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(feedback);
    expect(repo.updates).toHaveLength(0);
  });

  it("rejects a Priority change on an archived Project with 409", async () => {
    const { repo, feedback, routes } = await setup("OWNER", { archived: true });
    const res = await patch(routes.PATCH, feedback.id, { priority: "High" });
    expect(res.status).toBe(409);
    expect((await errorOf(res)).code).toBe("project_archived");
    expect(repo.updates).toHaveLength(0);
  });
});

describe("PATCH feedback: Content_Edit (Req 9.7 to 9.11, 9.16, 13.11)", () => {
  const edit = { title: "Clipped label", body: "The CTA label is cut off", category: "Content" };

  it("saves the content, bumps Content_Version, sets editedAt and stores Revision 2", async () => {
    const { repo, feedback, routes } = await setup("REVIEWER");
    const res = await patch(routes.PATCH, feedback.id, { ...edit, expectedVersion: 1 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ...feedback,
      ...edit,
      contentVersion: 2,
      editedAt: now.toISOString(),
    });
    expect(repo.revisions.map((r) => r.version)).toEqual([1, 2]);
    expect(repo.revisions[1]).toEqual({
      feedbackId: feedback.id,
      version: 2,
      title: edit.title,
      body: edit.body,
      category: "CONTENT",
      editorId: userId,
    });
    expect(repo.updates).toHaveLength(0);
  });

  it("returns the Feedback unchanged without a write when the content is the same", async () => {
    const { repo, feedback, routes } = await setup("MEMBER");
    const res = await patch(routes.PATCH, feedback.id, {
      title: feedback.title,
      body: feedback.body,
      category: feedback.category,
      expectedVersion: 1,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(feedback);
    expect(repo.contentUpdates).toHaveLength(0);
    expect(repo.revisions).toHaveLength(1);
  });

  it.each([["OWNER"], ["MEMBER"], ["REVIEWER"]] as const)(
    "rejects a %s who is not the author with 403 and changes nothing",
    async (otherRole) => {
      const { repo, feedback, routes } = await setup("MEMBER", { otherRole });
      const before = structuredClone(repo.feedback);
      const res = await patch(routes.PATCH, feedback.id, { ...edit, expectedVersion: 1 }, otherId);
      expect(res.status).toBe(403);
      expect((await errorOf(res)).code).toBe("forbidden");
      expect(repo.feedback).toEqual(before);
      expect(repo.contentUpdates).toHaveLength(0);
    },
  );

  it("returns 409 version_conflict with the current Feedback for a stale expectedVersion", async () => {
    const { repo, feedback, routes } = await setup("MEMBER");
    const res = await patch(routes.PATCH, feedback.id, { ...edit, expectedVersion: 2 });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: { code: string }; current: FullDto };
    expect(body.error.code).toBe("version_conflict");
    expect(body.current).toEqual(feedback);
    expect(repo.contentUpdates).toHaveLength(0);
    expect(repo.revisions).toHaveLength(1);
  });

  it("returns 409 with the winner's content when another edit saves between read and write", async () => {
    const { repo, feedback, routes } = await setup("MEMBER");
    const read = repo.findFeedback.bind(repo);
    let raced = false;
    repo.findFeedback = async (pid, fid) => {
      const row = await read(pid, fid);
      if (!raced) {
        raced = true;
        // Another edit commits Content_Version 2 after this request read version 1.
        const stored = repo.feedback[0];
        if (stored) repo.feedback[0] = { ...stored, title: "Winner", contentVersion: 2 };
      }
      return row;
    };
    const res = await patch(routes.PATCH, feedback.id, { ...edit, expectedVersion: 1 });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: { code: string }; current: FullDto };
    expect(body.error.code).toBe("version_conflict");
    expect(body.current).toMatchObject({ title: "Winner", contentVersion: 2 });
    expect(repo.feedback[0]).toMatchObject({ title: "Winner", contentVersion: 2 });
    expect(repo.revisions).toHaveLength(1);
  });

  it("rejects a Content_Edit on an archived Project with 409 project_archived", async () => {
    const { repo, feedback, routes } = await setup("OWNER", { archived: true });
    const res = await patch(routes.PATCH, feedback.id, { ...edit, expectedVersion: 1 });
    expect(res.status).toBe(409);
    expect((await errorOf(res)).code).toBe("project_archived");
    expect(repo.contentUpdates).toHaveLength(0);
  });

  it("rejects a Content_Edit without expectedVersion with 400 naming it", async () => {
    const { repo, feedback, routes } = await setup("MEMBER");
    const res = await patch(routes.PATCH, feedback.id, edit);
    expect(res.status).toBe(400);
    expect((await errorOf(res)).fields).toEqual(["expectedVersion"]);
    expect(repo.contentUpdates).toHaveLength(0);
  });
});

describe("applyContentEdit", () => {
  const row = {
    id: "f",
    title: "Clipped",
    body: "Label cut off",
    category: "BUG" as const,
    contentVersion: 3,
    editedAt: null,
    status: "OPEN",
    priority: "HIGH",
  };

  it("is a conflict for a stale version, even with equal content", () => {
    const same = { title: row.title, body: row.body, category: "Bug" as const };
    expect(applyContentEdit(row, { ...same, expectedVersion: 2 }, now)).toEqual({
      kind: "conflict",
    });
    expect(applyContentEdit(row, { ...same, expectedVersion: 3 }, now)).toEqual({ kind: "noop" });
  });

  it("updates content, version and editedAt and keeps every other field", () => {
    const result = applyContentEdit(
      row,
      { title: "New", body: "", category: "Design", expectedVersion: 3 },
      now,
    );
    expect(result).toEqual({
      kind: "update",
      row: { ...row, title: "New", body: "", category: "DESIGN", contentVersion: 4, editedAt: now },
      revision: { version: 4, title: "New", body: "", category: "DESIGN" },
    });
  });
});

describe("PATCH feedback pure helpers", () => {
  const t = new Date("2026-03-01T00:00:00Z");

  it("applyStatusChange keeps the resolved timestamp in step with Resolved", () => {
    const open = { status: "Open" as const, resolvedAt: null };
    expect(applyStatusChange(open, "Resolved", t)).toEqual({ status: "Resolved", resolvedAt: t });
    const resolved = { status: "Resolved" as const, resolvedAt: created };
    expect(applyStatusChange(resolved, "Resolved", t)).toBe(resolved);
    expect(applyStatusChange(resolved, "Open", t)).toEqual({ status: "Open", resolvedAt: null });
    expect(applyStatusChange(open, IN_PROGRESS, t)).toEqual({
      status: IN_PROGRESS,
      resolvedAt: null,
    });
  });

  it("minRoleForPatch is Member with status and Reviewer for an Anchor only", () => {
    expect(minRoleForPatch({ status: "Open" })).toBe("Member");
    expect(minRoleForPatch({ status: "Open", anchor })).toBe("Member");
    expect(minRoleForPatch({ anchor })).toBe("Reviewer");
    expect(operationForPatch({ anchor })).toBe("feedback.reattach");
    expect(operationForPatch({ status: "Resolved" })).toBe("feedback.status");
  });

  it("applyReattach replaces only the Anchor", () => {
    const row = { id: "f", title: "t", status: "Open", resolvedAt: null, anchor };
    expect(applyReattach(row, newAnchor)).toEqual({ ...row, anchor: newAnchor });
    expect(row.anchor).toBe(anchor);
  });
});
