// Database integration tests for Projects (Req 5.7, 5.8, 5.10). Requests run through the real
// route handlers and Permission_Guard with the Prisma implementations bound to
// TEST_DATABASE_URL. Runs only through `pnpm test:db`.
import { ProjectParams } from "@pinpoint/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type { AuthStore } from "@/server/auth-core";
import { fixedDb } from "@/server/db-source";
import { defineRoute, json } from "@/server/http";
import type { RouteDeps } from "@/server/http";
import { feedbackCollectionRoutes } from "@/server/routes/feedback";
import { projectArchiveRoute, projectCollectionRoutes } from "@/server/routes/projects";
import { reviewTokenRoute } from "@/server/routes/review-token";
import { createPrismaFeedbackRepo } from "@/server/services/feedback";
import { createPrismaProjectRepo, prismaProjectWriter } from "@/server/services/projects";
import type { ProjectRepo } from "@/server/services/projects";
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
import type { Claims } from "./support";

let prisma: PrismaClient;
let store: AuthStore;
let deps: RouteDeps;
let repo: ProjectRepo;

beforeAll(() => {
  ({ prisma, store } = openTestDatabase());
  deps = routeDeps(prisma, store);
  repo = createPrismaProjectRepo(fixedDb(prisma));
});

afterAll(async () => {
  await prisma.$disconnect();
});

async function createProject(claims: Claims, name: string): Promise<string> {
  const res = await call(projectCollectionRoutes(repo, deps).POST, "/api/projects", {
    claims,
    body: { name, baseUrl: `${SITE}/` },
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

async function archive(claims: Claims, projectId: string): Promise<Response> {
  return call(projectArchiveRoute(repo, deps), `/api/projects/${projectId}/archive`, {
    method: "POST",
    claims,
    params: { projectId },
  });
}

async function errorCode(res: Response): Promise<string> {
  return ((await res.json()) as { error: { code: string } }).error.code;
}

describe("archived Project writes (Req 5.7)", () => {
  let owner: Claims;
  let projectId: string;

  beforeEach(async () => {
    await truncateAll(prisma);
    owner = await signIn(await createUser(prisma, "Olive Owner"), store);
    projectId = await createProject(owner, "Archived site");
  });

  it("rejects Feedback, Reply and Review_Token creation with 409 and writes nothing", async () => {
    const feedbackRoutes = feedbackCollectionRoutes(
      createPrismaFeedbackRepo(fixedDb(prisma)),
      deps,
    );
    const feedbackPath = `/api/projects/${projectId}/feedback`;
    const params = { projectId };

    // Before archiving: a Review_Token and one Feedback are created normally.
    const tokenRes = await call(reviewTokenRoute(deps), `/api/projects/${projectId}/review-token`, {
      method: "POST",
      claims: owner,
      params,
    });
    expect(tokenRes.status).toBe(200);
    const { reviewToken } = (await tokenRes.json()) as { reviewToken: string };
    const created = await call(feedbackRoutes.POST, feedbackPath, {
      claims: owner,
      body: feedbackBody("Before archive"),
      params,
    });
    expect(created.status).toBe(201);
    const feedbackId = ((await created.json()) as { id: string }).id;

    const archived = await archive(owner, projectId);
    expect(archived.status).toBe(200);
    expect(((await archived.json()) as { archivedAt: string | null }).archivedAt).not.toBeNull();

    // Reply creation has no route yet (task 12); this probe runs the real pipeline and guard
    // for the `reply.create` operation and inserts a Reply only if the guard lets it through.
    const replyRoute = defineRoute(
      {
        op: "reply.create",
        params: ProjectParams,
        handler: async ({ principal }) => {
          await prisma.reply.create({
            data: { feedbackId, authorId: principal.userId, body: "Too late" },
          });
          return json({ ok: true }, { status: 201 });
        },
      },
      deps,
    );

    const before = {
      feedback: await prisma.feedback.count(),
      pages: await prisma.page.count(),
    };
    const attempts = [
      // Session (Dashboard and Review_Workspace)
      await call(feedbackRoutes.POST, feedbackPath, {
        claims: owner,
        body: feedbackBody("After archive"),
        params,
      }),
      // Review_Token issued before archiving, from the customer site (Widget)
      await call(feedbackRoutes.POST, feedbackPath, {
        bearer: reviewToken,
        origin: SITE,
        body: feedbackBody("After archive via widget"),
        params,
      }),
      await call(replyRoute, `/api/projects/${projectId}/feedback/${feedbackId}/replies`, {
        claims: owner,
        body: { body: "Too late" },
        params,
      }),
      await call(reviewTokenRoute(deps), `/api/projects/${projectId}/review-token`, {
        method: "POST",
        claims: owner,
        params,
      }),
    ];
    for (const res of attempts) {
      expect(res.status).toBe(409);
      expect(await errorCode(res)).toBe("project_archived");
    }
    expect({ feedback: await prisma.feedback.count(), pages: await prisma.page.count() }).toEqual(
      before,
    );
    expect(await prisma.reply.count()).toBe(0);

    // The archived Project stays readable.
    const list = await call(
      feedbackRoutes.GET,
      `${feedbackPath}?pageUrl=${encodeURIComponent(`${SITE}/pricing`)}`,
      { claims: owner, params },
    );
    expect(list.status).toBe(200);
    expect(((await list.json()) as { items: unknown[] }).items).toHaveLength(1);
  });
});

describe("archived list filter (Req 5.8)", () => {
  beforeEach(async () => {
    await truncateAll(prisma);
  });

  it("lists archived Projects only when the archived filter is selected", async () => {
    const owner = await signIn(await createUser(prisma, "Olive Owner"), store);
    const active = await createProject(owner, "Active site");
    const old = await createProject(owner, "Old site");
    expect((await archive(owner, old)).status).toBe(200);

    const { GET } = projectCollectionRoutes(repo, deps);
    const names = async (query: string) => {
      const res = await call(GET, `/api/projects${query}`, { claims: owner });
      expect(res.status).toBe(200);
      return ((await res.json()) as { items: { id: string }[] }).items.map((p) => p.id);
    };
    expect(await names("")).toEqual([active]);
    expect(await names("?archived=false")).toEqual([active]);
    expect(await names("?archived=true")).toEqual([old]);
  });
});

describe("Project creation transaction (Req 5.10)", () => {
  beforeEach(async () => {
    await truncateAll(prisma);
  });

  it("saves neither the Project nor the Owner Membership when the transaction fails", async () => {
    const owner = await signIn(await createUser(prisma, "Olive Owner"), store);
    const injected = new Error("injected failure after the Membership insert");
    // The real Prisma transaction and writer; the failure comes after both inserts ran.
    const failingRepo: ProjectRepo = {
      ...repo,
      transaction: (fn) =>
        prisma.$transaction((tx) => {
          const writer = prismaProjectWriter(tx);
          return fn({
            createProject: writer.createProject,
            async createOwnerMembership(projectId, userId) {
              await writer.createOwnerMembership(projectId, userId);
              throw injected;
            },
          });
        }),
    };
    const logged: unknown[] = [];
    const { POST } = projectCollectionRoutes(failingRepo, {
      ...deps,
      logError: (_requestId, err) => logged.push(err),
    });

    const res = await call(POST, "/api/projects", {
      claims: owner,
      body: { name: "Never saved", baseUrl: `${SITE}/` },
    });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: {
        code: "project_not_created",
        message: "The project was not created. Please try again.",
      },
    });
    expect(logged).toEqual([injected]);
    expect(await prisma.project.count()).toBe(0);
    expect(await prisma.membership.count()).toBe(0);

    // The same input succeeds with the unmodified repository: one Project, one Owner row.
    const id = await createProject(owner, "Never saved");
    expect(await prisma.project.count()).toBe(1);
    expect(await prisma.membership.findMany({ select: { projectId: true, role: true } })).toEqual([
      { projectId: id, role: "OWNER" },
    ]);
  });
});
