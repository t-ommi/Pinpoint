// Database integration tests for Session revocation (Req 4.6, 4.12). A Dashboard request is
// authenticated by `getCurrentUser()`, which requires an active Session row; the Dashboard
// layout sends a request without one to `loginPathFor(<requested path>)`. These tests use the
// same `resolveCurrentUser` check and Prisma store on TEST_DATABASE_URL, so no browser or
// Next.js runtime is needed. Runs only through `pnpm test:db`.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { LOGIN_PATH, loginPathFor } from "@/lib/auth-paths";
import { SESSION_MAX_AGE_SECONDS, endSession, resolveCurrentUser } from "@/server/auth-core";
import type { AuthStore, AuthUser } from "@/server/auth-core";
import { fixedDb } from "@/server/db-source";
import type { RouteDeps } from "@/server/http";
import { projectCollectionRoutes } from "@/server/routes/projects";
import { createPrismaProjectRepo } from "@/server/services/projects";
import { call, createUser, openTestDatabase, routeDeps, signIn, truncateAll } from "./support";
import type { Claims } from "./support";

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

/** The Dashboard layout's decision: null to render, otherwise the redirect target. */
async function dashboardRedirect(claims: Claims, requestPath: string): Promise<string | null> {
  const user = await resolveCurrentUser(claims, new Date(), store);
  return user === null ? loginPathFor(requestPath) : null;
}

async function listProjects(claims: Claims): Promise<Response> {
  const { GET } = projectCollectionRoutes(createPrismaProjectRepo(fixedDb(prisma)), deps);
  return call(GET, "/api/projects", { claims });
}

describe("Dashboard Session revocation (Req 4.6, 4.12)", () => {
  let user: AuthUser;

  beforeEach(async () => {
    await truncateAll(prisma);
    user = await createUser(prisma, "Sam Signed-in");
  });

  it("renders the Dashboard for an active Session row", async () => {
    const claims = await signIn(user, store);
    expect(await resolveCurrentUser(claims, new Date(), store)).toEqual(user);
    expect(await dashboardRedirect(claims, "/projects")).toBeNull();
    expect((await listProjects(claims)).status).toBe(200);
  });

  it("redirects to /login after sign-out deletes the Session row", async () => {
    const claims = await signIn(user, store);
    const other = await signIn(user, store);

    await endSession(claims.sid, store);

    expect(await prisma.session.findUnique({ where: { sessionToken: claims.sid } })).toBeNull();
    const target = await dashboardRedirect(claims, "/projects/abc?tab=feedback");
    expect(target).toBe(loginPathFor("/projects/abc?tab=feedback"));
    expect(new URL(target as string, "http://app.test").pathname).toBe(LOGIN_PATH);
    expect((await listProjects(claims)).status).toBe(401);
    // A second sign-out is a no-op, and the User's other Session is untouched.
    await endSession(claims.sid, store);
    expect(await dashboardRedirect(other, "/projects")).toBeNull();
  });

  it("redirects to /login once the Session row has expired", async () => {
    const claims = await signIn(user, store);
    await prisma.session.update({
      where: { sessionToken: claims.sid },
      data: { expires: new Date(Date.now() - 1000) },
    });

    const target = await dashboardRedirect(claims, "/account");
    expect(target).toBe(loginPathFor("/account"));
    expect(new URL(target as string, "http://app.test").pathname).toBe(LOGIN_PATH);
    expect((await listProjects(claims)).status).toBe(401);
  });

  it("treats a Session started more than 30 days ago as expired", async () => {
    const started = new Date(Date.now() - SESSION_MAX_AGE_SECONDS * 1000 - 1000);
    const claims = await signIn(user, store, started);
    const row = await prisma.session.findUniqueOrThrow({ where: { sessionToken: claims.sid } });
    expect(row.expires.getTime()).toBe(started.getTime() + SESSION_MAX_AGE_SECONDS * 1000);
    expect(await dashboardRedirect(claims, "/projects")).toBe(loginPathFor("/projects"));
    expect((await listProjects(claims)).status).toBe(401);
  });
});
