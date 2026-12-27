// Unit tests for `PATCH /api/projects/:projectId/feedback/:feedbackId` and its pure helpers
// (Req 20.1 to 20.5, 20.7, 20.8, 28.5, 28.8). Requests run through the real `defineRoute`
// pipeline with a real Review_Token; Memberships and Feedback come from in-memory stores.
import { STATUSES } from "@pinpoint/shared";
import type { Anchor } from "@pinpoint/shared";
import { describe, expect, it } from "vitest";
import { memoryFeedbackRepo } from "../../../test/helpers/feedback-repo";
import { fromDbRole } from "../enum-map";
import type { MembershipRow } from "../guard";
import type { RouteDeps } from "../http";
import { unlimitedRateLimiter } from "../../../test/helpers/rate-limiter";
import { issueReviewToken } from "../review-token";
import {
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

async function setup(role: MembershipRow["role"] = "MEMBER", options: { archived?: boolean } = {}) {
  const repo = memoryFeedbackRepo(
    [{ id: projectId, baseUrl: `${site}/`, allowedOrigins: [] }],
    { [userId]: "Mia Member" },
    () => created,
  );
  const deps: Partial<RouteDeps> = {
    rateLimit: unlimitedRateLimiter,
    now: () => now,
    appUrl: () => appUrl,
    reviewTokenSecret: () => secret,
    readProjectOrigins: async (pid) =>
      pid === projectId ? { baseUrl: `${site}/`, allowedOrigins: [] } : null,
    readMembership: async (pid, uid) =>
      pid === projectId && uid === userId
        ? { role, project: { id: projectId, archivedAt: options.archived ? created : null } }
        : null,
    readResource: async (pid, kind, id) =>
      kind === "feedback" && repo.feedback.some((f) => f.id === id && f.page.projectId === pid),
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
      anchor,
    },
  );
  return { repo, feedback, routes: feedbackItemRoutes(repo, deps) };
}

async function patch(
  handler: Awaited<ReturnType<typeof setup>>["routes"]["PATCH"],
  feedbackId: string,
  body: unknown,
) {
  const { token } = await issueReviewToken(userId, projectId, now, { secret });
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
    const extra = await patch(routes.PATCH, feedback.id, { anchor: newAnchor, title: "x" });
    expect(extra.status).toBe(400);
    expect((await errorOf(extra)).fields).toEqual(["title"]);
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
