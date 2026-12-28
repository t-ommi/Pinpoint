// Shared setup for the apps/web database integration tests. They run only through
// `pnpm test:db` (prisma/vitest.db.config.ts), against TEST_DATABASE_URL after the global setup
// has refused DATABASE_URL and DIRECT_URL and migrated the test database.
//
// Every repository, reader and store is built with `fixedDb(testClient)`, and `routeDeps` fills
// every RouteDeps field, so no request reads the db.ts singleton or the environment. As a second
// fence, the db.ts singleton slot is pointed at the test client, so a missed dependency still
// cannot reach the development database.
import type { PrismaClient } from "@/generated/prisma/client";
import { createPrismaAuthStore, resolveCurrentUser, startSession } from "@/server/auth-core";
import type { AuthStore, AuthUser } from "@/server/auth-core";
import { fixedDb } from "@/server/db-source";
import {
  createPrismaItemReader,
  createPrismaMembershipReader,
  createPrismaResourceReader,
} from "@/server/guard";
import type { RouteDeps, RouteHandler } from "@/server/http";
import { createPrismaRateLimiter } from "@/server/rate-limit";
import { createTestClient, truncateAll } from "../../../prisma/integration/test-database";

export const APP_URL = "http://localhost:3000";
export const SITE = "http://localhost:5173";
export const REVIEW_TOKEN_SECRET = "integration-review-token-secret-0123456789";

/** Request header carrying the decoded Auth.js claims, standing in for the session cookie. */
const CLAIMS_HEADER = "x-test-session-claims";

export type Claims = { userId: string; sid: string };

export function openTestDatabase(): { prisma: PrismaClient; store: AuthStore } {
  const prisma = createTestClient();
  (globalThis as { pinpointPrisma?: PrismaClient }).pinpointPrisma = prisma;
  return { prisma, store: createPrismaAuthStore(fixedDb(prisma)) };
}

export { truncateAll };

/**
 * Route dependencies on the test database. `sessionUserId` follows `getCurrentUser()`: the
 * decoded claims must match an active Session row, read from the database at request time.
 */
export function routeDeps(
  prisma: PrismaClient,
  store: AuthStore,
  overrides: Partial<RouteDeps> = {},
): RouteDeps {
  const db = fixedDb(prisma);
  const now = overrides.now ?? (() => new Date());
  return {
    now,
    appUrl: () => APP_URL,
    reviewTokenSecret: () => REVIEW_TOKEN_SECRET,
    readProjectOrigins: (projectId) =>
      prisma.project.findUnique({
        where: { id: projectId },
        select: { baseUrl: true, allowedOrigins: true },
      }),
    readMembership: createPrismaMembershipReader(db),
    readResource: createPrismaResourceReader(db),
    readItem: createPrismaItemReader(db),
    sessionUserId: async (req) => (await currentUser(req, now(), store))?.id ?? null,
    rateLimit: createPrismaRateLimiter(db),
    logError: () => undefined,
    ...overrides,
  };
}

/** The signed-in User for a request, as `getCurrentUser()` decides it. */
export async function currentUser(
  req: Request,
  now: Date,
  store: AuthStore,
): Promise<AuthUser | null> {
  const raw = req.headers.get(CLAIMS_HEADER);
  return resolveCurrentUser(raw === null ? null : (JSON.parse(raw) as Claims), now, store);
}

let userCounter = 0;

export async function createUser(prisma: PrismaClient, name: string): Promise<AuthUser> {
  userCounter += 1;
  return prisma.user.create({
    data: { name, email: `user-${userCounter}-${Date.now()}@example.test`, passwordHash: "x" },
    select: { id: true, name: true, email: true },
  });
}

/** Signs the User in: writes the Session row and returns the claims the JWT would carry. */
export async function signIn(user: AuthUser, store: AuthStore, now = new Date()): Promise<Claims> {
  const { sid } = await startSession(user.id, now, store);
  return { userId: user.id, sid };
}

type CallOptions = {
  method?: string;
  claims?: Claims;
  bearer?: string;
  origin?: string;
  body?: unknown;
  params?: Record<string, string>;
};

/** Calls a route handler the way Next.js does. */
export function call(handler: RouteHandler, path: string, options: CallOptions = {}) {
  const headers = new Headers();
  if (options.claims !== undefined) headers.set(CLAIMS_HEADER, JSON.stringify(options.claims));
  if (options.bearer !== undefined) headers.set("authorization", `Bearer ${options.bearer}`);
  if (options.origin !== undefined) headers.set("origin", options.origin);
  if (options.body !== undefined) headers.set("content-type", "application/json");
  const req = new Request(`${APP_URL}${path}`, {
    method: options.method ?? (options.body === undefined ? "GET" : "POST"),
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  return handler(req, { params: Promise.resolve(options.params ?? {}) });
}

export const ANCHOR = {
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
} as const;

export function feedbackBody(title = "Clipped label") {
  return {
    pageUrl: `${SITE}/pricing`,
    title,
    body: "The label is cut off.",
    category: "Bug",
    priority: "Medium",
    anchor: ANCHOR,
  };
}
