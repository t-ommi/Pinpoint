// Database integration tests: a Review_Token is checked against the current Membership on every
// request (Req 8.5). The token stays valid; removing the Membership gives the Not_Found_Response
// and a Role downgrade gives 403. Runs only through `pnpm test:db`.
import { UuidSchema } from "@pinpoint/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { PrismaClient } from "@/generated/prisma/client";
import type { AuthStore } from "@/server/auth-core";
import { fixedDb } from "@/server/db-source";
import { defineRoute, json } from "@/server/http";
import type { RouteDeps } from "@/server/http";
import { feedbackCollectionRoutes, meRoute } from "@/server/routes/feedback";
import { projectCollectionRoutes } from "@/server/routes/projects";
import { reviewTokenRoute } from "@/server/routes/review-token";
import { createPrismaFeedbackRepo } from "@/server/services/feedback";
import { createPrismaProjectRepo } from "@/server/services/projects";
import {
  SITE,
  call,
  createUser,
  feedbackBody,
  openTestDatabase,
  routeDeps,
  signIn,
  truncateAll,
} from "./support";

let prisma: PrismaClient;
let store: AuthStore;
let deps: RouteDeps;

beforeAll(() => {
  ({ prisma, store } = openTestDatabase());
  deps = routeDeps(prisma, store);
});

afterAll(async () => {
  await prisma.$disconnect();
});

const NOT_FOUND = { error: { code: "not_found", message: "Not found" } };

describe("Review_Token and current Membership (Req 8.5)", () => {
  let projectId: string;
  let memberId: string;
  let token: string;
  let feedbackId: string;

  beforeEach(async () => {
    await truncateAll(prisma);
    const owner = await signIn(await createUser(prisma, "Olive Owner"), store);
    const created = await call(
      projectCollectionRoutes(createPrismaProjectRepo(fixedDb(prisma)), deps).POST,
      "/api/projects",
      { claims: owner, body: { name: "Site", baseUrl: `${SITE}/` } },
    );
    projectId = ((await created.json()) as { id: string }).id;

    const member = await createUser(prisma, "Max Member");
    memberId = member.id;
    await prisma.membership.create({ data: { projectId, userId: memberId, role: "MEMBER" } });
    const tokenRes = await call(reviewTokenRoute(deps), `/api/projects/${projectId}/review-token`, {
      method: "POST",
      claims: await signIn(member, store),
      params: { projectId },
    });
    expect(tokenRes.status).toBe(200);
    token = ((await tokenRes.json()) as { reviewToken: string }).reviewToken;

    const fb = await call(
      feedbackCollectionRoutes(createPrismaFeedbackRepo(fixedDb(prisma)), deps).POST,
      `/api/projects/${projectId}/feedback`,
      { bearer: token, origin: SITE, body: feedbackBody(), params: { projectId } },
    );
    expect(fb.status).toBe(201);
    feedbackId = ((await fb.json()) as { id: string }).id;
  });

  // The Status-change route arrives with task 12. This Widget route runs the real pipeline and
  // guard for `feedback.status` (minimum Member) and writes only when the guard allows it.
  function statusRoute() {
    return defineRoute(
      {
        widget: true,
        op: "feedback.status",
        params: z.object({ projectId: UuidSchema, feedbackId: UuidSchema }),
        resource: (p) => ({ kind: "feedback", id: p.feedbackId }),
        handler: async ({ params }) => {
          await prisma.feedback.update({
            where: { id: params.feedbackId },
            data: { status: "IN_PROGRESS" },
          });
          return json({ ok: true });
        },
      },
      deps,
    );
  }

  const asWidget = (extra: { body?: unknown; params?: Record<string, string> } = {}) => ({
    bearer: token,
    origin: SITE,
    params: { projectId },
    ...extra,
  });

  async function me(): Promise<Response> {
    return call(meRoute(deps), `/api/projects/${projectId}/me`, asWidget());
  }

  async function changeStatus(): Promise<Response> {
    return call(
      statusRoute(),
      `/api/projects/${projectId}/feedback/${feedbackId}`,
      asWidget({ body: {}, params: { projectId, feedbackId } }),
    );
  }

  async function status(): Promise<string> {
    return (await prisma.feedback.findUniqueOrThrow({ where: { id: feedbackId } })).status;
  }

  it("gives 403 with the same token after the Role is downgraded below the minimum", async () => {
    expect(await (await me()).json()).toEqual({ role: "Member" });

    await prisma.membership.update({
      where: { projectId_userId: { projectId, userId: memberId } },
      data: { role: "REVIEWER" },
    });

    const res = await changeStatus();
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("forbidden");
    expect(await status()).toBe("OPEN");
    // Operations the new Role still allows keep working.
    const meRes = await me();
    expect(meRes.status).toBe(200);
    expect(await meRes.json()).toEqual({ role: "Reviewer" });
  });

  it("allows the Member operation before the downgrade", async () => {
    expect((await changeStatus()).status).toBe(200);
    expect(await status()).toBe("IN_PROGRESS");
  });

  it("gives the Not_Found_Response with the same token after the Membership is removed", async () => {
    await prisma.membership.delete({
      where: { projectId_userId: { projectId, userId: memberId } },
    });
    const feedbackBefore = await prisma.feedback.count();

    const responses = [
      await me(),
      await call(
        feedbackCollectionRoutes(createPrismaFeedbackRepo(fixedDb(prisma)), deps).POST,
        `/api/projects/${projectId}/feedback`,
        asWidget({ body: feedbackBody("After removal") }),
      ),
      await changeStatus(),
    ];
    for (const res of responses) {
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual(NOT_FOUND);
    }
    expect(await prisma.feedback.count()).toBe(feedbackBefore);
    expect(await status()).toBe("OPEN");
  });
});
