// Feature: pinpoint-mvp, Property 9: Access checks apply in a fixed order
//
// **Validates: Requirements 6.4, 6.5, 6.6, 6.7, 6.8, 6.10, 6.13, 8.5**
//
// The guard is checked at three levels against one reference model:
//   1. `decideAccess` for every combination of facts;
//   2. `authorize` with recording readers: the thrown error is the first failed check, and a
//      non-member causes no resource read;
//   3. `defineRoute` with in-memory tables: the HTTP status is the first failed check, the
//      handler runs only when allowed, and Review_Token requests use the Membership as it is at
//      request time (removed -> 404, downgraded -> 403).
import { FeedbackParams, PERMISSIONS, ROLES } from "@pinpoint/shared";
import type { Operation, Role } from "@pinpoint/shared";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { toDbRole } from "./enum-map";
import { ApiError } from "./errors";
import { ARCHIVED_READ_ONLY_OPERATIONS, accessError, authorize, decideAccess } from "./guard";
import type { AccessDecision, GuardReaders, MembershipRow, Principal, ResourceKind } from "./guard";
import { defineRoute, json } from "./http";
import type { RouteDeps } from "./http";
import { issueReviewToken } from "./review-token";

const RUNS = { numRuns: 100 };

// ---------------------------------------------------------------------------------------------
// Reference model, written independently of guard.ts

const RANK: Record<Role, number> = { Reviewer: 1, Member: 2, Owner: 3 };

type ModelFacts = {
  authenticated: boolean;
  role: Role | null;
  resourceInProject: boolean;
  minRole: Role;
  write: boolean;
  archived: boolean;
};

/** Returns the first failed check in the order of Req 6.13, then the archived check (Req 5.7). */
function model(f: ModelFacts): AccessDecision {
  const checks: [boolean, AccessDecision][] = [
    [!f.authenticated, "unauthorized"],
    [f.role === null, "not_found"],
    [!f.resourceInProject, "not_found"],
    [f.role !== null && RANK[f.role] < RANK[f.minRole], "forbidden"],
    [f.write && f.archived, "project_archived"],
  ];
  return checks.find(([failed]) => failed)?.[1] ?? "allowed";
}

const STATUS: Record<AccessDecision, number> = {
  unauthorized: 401,
  not_found: 404,
  forbidden: 403,
  project_archived: 409,
  allowed: 200,
};

// ---------------------------------------------------------------------------------------------
// Arbitraries

const role = fc.constantFrom<Role>(...ROLES);
const roleOrNone = fc.option(role, { nil: null });
const operation = fc.constantFrom(...(Object.keys(PERMISSIONS) as Operation[]));
const kind = fc.constantFrom<ResourceKind>("page", "feedback", "reply", "invite", "membership");

const projectId = "22222222-2222-4222-8222-222222222222";
const otherProjectId = "33333333-3333-4333-8333-333333333333";
const userId = "11111111-1111-4111-8111-111111111111";
const resourceId = "44444444-4444-4444-8444-444444444444";
const secret = "access-order-property-secret";
const appUrl = "https://app.example.test";
const now = new Date("2026-01-01T00:00:00Z");

/** Where the referenced resource lives: no reference, the path Project, another Project, none. */
type ResourceState = "none" | "same" | "other" | "missing";
const resourceState = fc.constantFrom<ResourceState>("none", "same", "other", "missing");

const inProject = (state: ResourceState): boolean => state === "none" || state === "same";

/** An in-memory resource table for one resource state. */
function resourceOwner(state: ResourceState): string | null {
  if (state === "same") return projectId;
  if (state === "other") return otherProjectId;
  return null;
}

function membershipRow(r: Role | null, archived: boolean): MembershipRow | null {
  return r === null
    ? null
    : { role: toDbRole(r), project: { id: projectId, archivedAt: archived ? now : null } };
}

// ---------------------------------------------------------------------------------------------
// 1. decideAccess

describe("Property 9: decideAccess", () => {
  it("returns the first failed check for every combination of facts", () => {
    fc.assert(
      fc.property(
        fc.record({
          authenticated: fc.boolean(),
          role: roleOrNone,
          resourceInProject: fc.boolean(),
          minRole: role,
          write: fc.boolean(),
          archived: fc.boolean(),
        }),
        (facts) => {
          expect(decideAccess(facts)).toBe(model(facts));
        },
      ),
      RUNS,
    );
  });
});

// ---------------------------------------------------------------------------------------------
// 2. authorize with recording readers

describe("Property 9: authorize", () => {
  it("throws the first failed check and reads resources only for members", async () => {
    await fc.assert(
      fc.asyncProperty(
        roleOrNone,
        resourceState,
        kind,
        role,
        fc.boolean(),
        fc.boolean(),
        fc.constantFrom<Principal["via"]>("session", "review-token"),
        async (memberRole, resState, resKind, minRole, write, archived, via) => {
          const reads = { membership: 0, resource: 0 };
          const owner = resourceOwner(resState);
          const readers: GuardReaders = {
            readMembership: async (pid, uid) => {
              reads.membership += 1;
              return pid === projectId && uid === userId
                ? membershipRow(memberRole, archived)
                : null;
            },
            readResource: async (pid, k, id) => {
              reads.resource += 1;
              return k === resKind && id === resourceId && owner === pid;
            },
          };
          const principal: Principal =
            via === "session" ? { userId, via } : { userId, via, tokenProjectId: projectId };
          const expected = model({
            authenticated: true,
            role: memberRole,
            resourceInProject: inProject(resState),
            minRole,
            write,
            archived,
          });

          let outcome: AccessDecision | ApiError;
          try {
            const member = await authorize(
              principal,
              projectId,
              {
                minRole,
                resource: resState === "none" ? null : { kind: resKind, id: resourceId },
                write,
              },
              readers,
            );
            expect(member).toEqual({ projectId, role: memberRole, archived });
            outcome = "allowed";
          } catch (err) {
            if (!(err instanceof ApiError)) throw err;
            outcome = err;
          }

          if (expected === "allowed") {
            expect(outcome).toBe("allowed");
          } else {
            const want = accessError(expected);
            expect(outcome).toBeInstanceOf(ApiError);
            expect((outcome as ApiError).status).toBe(want.status);
            expect((outcome as ApiError).code).toBe(want.code);
          }
          // Membership is read on every call (Req 8.5); resources only for members (Req 6.4, 6.5).
          expect(reads.membership).toBe(1);
          expect(reads.resource).toBe(memberRole !== null && resState !== "none" ? 1 : 0);
        },
      ),
      RUNS,
    );
  });
});

// ---------------------------------------------------------------------------------------------
// 3. defineRoute with in-memory tables

/** How the request authenticates. */
type AuthState = "none" | "session" | "token" | "token-expired" | "token-other-project" | "garbage";
const authState = fc.constantFrom<AuthState>(
  "none",
  "session",
  "token",
  "token-expired",
  "token-other-project",
  "garbage",
);

type World = {
  membership: Role | null;
  archived: boolean;
  resource: ResourceState;
  kind: ResourceKind;
};

type Calls = { membership: number; resource: number; handler: number };

function routeDeps(world: World, auth: AuthState, calls: Calls): Partial<RouteDeps> {
  return {
    now: () => now,
    appUrl: () => appUrl,
    reviewTokenSecret: () => secret,
    readProjectOrigins: async () => null,
    // Reads the world on every call, so a change between requests is seen at once (Req 8.5).
    readMembership: async (pid, uid) => {
      calls.membership += 1;
      return pid === projectId && uid === userId
        ? membershipRow(world.membership, world.archived)
        : null;
    },
    readResource: async (pid, k, id) => {
      calls.resource += 1;
      return k === world.kind && id === resourceId && resourceOwner(world.resource) === pid;
    },
    sessionUserId: async () => (auth === "session" ? userId : null),
    logError: (_id, err) => {
      throw err;
    },
  };
}

function makeRoute(op: Operation, world: World, auth: AuthState, calls: Calls) {
  return defineRoute(
    {
      widget: true,
      op,
      params: FeedbackParams,
      resource:
        world.resource === "none" ? undefined : (p) => ({ kind: world.kind, id: p.feedbackId }),
      handler: () => {
        calls.handler += 1;
        return json({ ok: true }, { status: 200 });
      },
    },
    routeDeps(world, auth, calls),
  );
}

async function authHeader(auth: AuthState): Promise<Record<string, string>> {
  switch (auth) {
    case "none":
    case "session":
      return {};
    case "token":
      return {
        authorization: `Bearer ${(await issueReviewToken(userId, projectId, now, { secret })).token}`,
      };
    case "token-expired": {
      const issued = new Date(now.getTime() - 2 * 60 * 60 * 1000);
      return {
        authorization: `Bearer ${(await issueReviewToken(userId, projectId, issued, { secret })).token}`,
      };
    }
    case "token-other-project":
      return {
        authorization: `Bearer ${(await issueReviewToken(userId, otherProjectId, now, { secret })).token}`,
      };
    case "garbage":
      return { authorization: "Bearer not-a-token" };
  }
}

async function send(op: Operation, world: World, auth: AuthState, calls: Calls) {
  const route = makeRoute(op, world, auth, calls);
  const req = new Request(`${appUrl}/api/projects/${projectId}/feedback/${resourceId}`, {
    method: "POST",
    headers: await authHeader(auth),
  });
  return route(req, {
    params: Promise.resolve({ projectId, feedbackId: resourceId }),
  });
}

const world = fc.record<World>({
  membership: roleOrNone,
  archived: fc.boolean(),
  resource: resourceState,
  kind,
});

describe("Property 9: defineRoute", () => {
  it("answers with the status of the first failed check and runs the handler only when allowed", async () => {
    await fc.assert(
      fc.asyncProperty(operation, world, authState, async (op, w, auth) => {
        const calls: Calls = { membership: 0, resource: 0, handler: 0 };
        const res = await send(op, w, auth, calls);
        const authenticated = auth === "session" || auth === "token";
        const expected = model({
          authenticated,
          role: w.membership,
          resourceInProject: inProject(w.resource),
          minRole: PERMISSIONS[op],
          write: ARCHIVED_READ_ONLY_OPERATIONS.has(op),
          archived: w.archived,
        });

        expect(res.status).toBe(STATUS[expected]);
        expect(calls.handler).toBe(expected === "allowed" ? 1 : 0);
        // No Project data is read without authentication (Req 6.10) and no resource data
        // without Membership (Req 6.4, 6.5).
        if (!authenticated) {
          expect(calls.membership).toBe(0);
          expect(calls.resource).toBe(0);
        } else {
          expect(calls.membership).toBe(1);
        }
        if (w.membership === null) expect(calls.resource).toBe(0);
        if (expected === "not_found") {
          expect(await res.json()).toEqual({ error: { code: "not_found", message: "Not found" } });
        }
      }),
      RUNS,
    );
  });

  it("re-checks Membership at request time for Review_Token requests", async () => {
    await fc.assert(
      fc.asyncProperty(operation, roleOrNone, async (op, after) => {
        // The token is issued while the User is an Owner of an active Project.
        const w: World = {
          membership: "Owner",
          archived: false,
          resource: "same",
          kind: "feedback",
        };
        const calls: Calls = { membership: 0, resource: 0, handler: 0 };
        const headers = await authHeader("token");

        const first = await send(op, w, "token", calls);
        expect(first.status).toBe(200);

        // The Membership is removed or its Role changed; the same token is sent again.
        w.membership = after;
        const route = makeRoute(op, w, "token", calls);
        const second = await route(
          new Request(`${appUrl}/api/projects/${projectId}/feedback/${resourceId}`, {
            method: "POST",
            headers,
          }),
          { params: Promise.resolve({ projectId, feedbackId: resourceId }) },
        );

        let want = 200;
        if (after === null) want = 404;
        else if (RANK[after] < RANK[PERMISSIONS[op]]) want = 403;
        expect(second.status).toBe(want);
        expect(calls.handler).toBe(want === 200 ? 2 : 1);
        expect(calls.membership).toBe(2);
      }),
      RUNS,
    );
  });
});
