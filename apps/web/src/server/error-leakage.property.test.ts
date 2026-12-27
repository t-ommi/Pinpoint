// Feature: pinpoint-mvp, Property 48: Error responses never leak internals
//
// **Validates: Requirements 31.7, 31.8**
//
// Checked at four levels:
//   1. `toErrorResponse` on arbitrary non-ApiError values (Errors with secret messages, stacks
//      and properties, Prisma-like errors, strings, plain objects, null): always 500 with
//      `INTERNAL_ERROR_BODY`, and no secret in the body.
//   2. `toErrorResponse` on every ApiError subclass, with secrets attached to the instance:
//      only `{ error: { code, message, fields? } }`, a known code and the fixed message.
//   3. `defineRoute` with a handler that throws random errors, and requests whose body, query,
//      Authorization header and cookies carry secret tokens: a generic 500 with an
//      `X-Request-Id`, and a server log with the request ID and route but none of the request
//      secrets.
//   4. Every 404 (missing Project, non-member, resource in another Project) has the same bytes.
import { FeedbackParams, ProjectParams } from "@pinpoint/shared";
import * as fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { ApiError } from "./errors";
import {
  API_ERROR_CODES,
  Forbidden,
  InvalidAnchorError,
  InvalidPageUrlError,
  InviteEmailMismatch,
  InviteInvalid,
  LastOwner,
  NotFound,
  OriginNotAllowed,
  PageOriginNotAllowed,
  PayloadTooLarge,
  ProjectArchived,
  ProjectNotCreated,
  RateLimited,
  RegistrationFailed,
  StatusConflict,
  Unauthorized,
  ValidationFailed,
} from "./errors";
import type { MembershipRow } from "./guard";
import { INTERNAL_ERROR_BODY, defineRoute, json, notFound, toErrorResponse } from "./http";
import type { RouteDeps } from "./http";

const RUNS = { numRuns: 100 };

const appUrl = "https://app.example.test";
const userId = "11111111-1111-4111-8111-111111111111";
const projectId = "22222222-2222-4222-8222-222222222222";
const otherProjectId = "33333333-3333-4333-8333-333333333333";
const now = new Date("2026-01-01T00:00:00Z");
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// ---------------------------------------------------------------------------------------------
// Arbitraries

/**
 * A secret-looking value with a distinctive prefix, so "the body does not contain it" cannot
 * fail by chance on a short substring of the generic message.
 */
const secret = (prefix: string) =>
  fc
    .string({ unit: fc.constantFrom(..."0123456789abcdefABCDEF"), minLength: 16, maxLength: 32 })
    .map((s) => `${prefix}${s}`);

/** Values the design names: SQL text, Prisma codes, env values, password hashes, tokens. */
const secretBundle = fc.record({
  sql: secret("SELECT_pw_").map((s) => `SELECT "passwordHash" FROM "User" WHERE id = '${s}'`),
  env: secret("DATABASE_URL_").map((s) => `postgres://admin:${s}@db.internal:5432/pinpoint`),
  hash: secret("argon2id_").map((s) => `$argon2id$v=19$m=19456,t=2,p=1$${s}`),
  token: secret("tok_"),
  prismaCode: fc.constantFrom("P2002", "P2025", "P2003", "P1001"),
});
type Secrets = typeof secretBundle extends fc.Arbitrary<infer T> ? T : never;

function secretStrings(s: Secrets): string[] {
  return [s.sql, s.env, s.hash, s.token, s.prismaCode, "db.internal", "passwordHash"];
}

/** A thrown value that is not an ApiError, built around the secrets. */
function thrownValue(s: Secrets): fc.Arbitrary<unknown> {
  const plainError = fc.constant(null).map(() => {
    const err = new Error(`query failed: ${s.sql}`);
    err.stack = `Error: ${s.env}\n    at handler (${s.hash}.ts:1:1)`;
    return err;
  });
  const prismaKnown = fc.constant(null).map(() => {
    const err = new Error(`Unique constraint failed on ${s.sql}`) as Error &
      Record<string, unknown>;
    err.name = "PrismaClientKnownRequestError";
    err.code = s.prismaCode;
    err.meta = { target: ["email"], modelName: "User", query: s.sql, token: s.token };
    err.clientVersion = "7.10.1";
    return err;
  });
  const prismaValidation = fc.constant(null).map(() => {
    const err = new Error(`Invalid \`prisma.user.create()\` invocation: { password: "${s.hash}" }`);
    err.name = "PrismaClientValidationError";
    (err as unknown as Record<string, unknown>).clientVersion = "7.10.1";
    return err;
  });
  const typeError = fc
    .constant(null)
    .map(() => new TypeError(`Cannot read ${s.token} of ${s.env}`));
  const withCause = fc
    .constant(null)
    .map(() => new Error(`wrapped ${s.token}`, { cause: new Error(s.sql) }));
  // Look like ApiErrors but are not instances, so they must not be trusted.
  const fakeApiError = fc.constant(null).map(() => ({
    status: 400,
    code: "validation_failed",
    publicMessage: s.token,
    message: s.sql,
    fields: [s.hash],
  }));
  return fc.oneof(
    plainError,
    prismaKnown,
    prismaValidation,
    typeError,
    withCause,
    fakeApiError,
    fc.constant(s.sql),
    fc.constant({ env: s.env, nested: { token: s.token } }),
    fc.constant([s.hash, s.token]),
    fc.constant(null),
    fc.constant(undefined),
    fc.integer(),
    fc.constant(Symbol(s.token)),
  );
}

// ---------------------------------------------------------------------------------------------
// 1. Unhandled thrown values

describe("Property 48: toErrorResponse on unhandled values", () => {
  it("returns 500 with the generic body and no secret", async () => {
    await fc.assert(
      fc.asyncProperty(
        secretBundle.chain((s) => fc.tuple(fc.constant(s), thrownValue(s))),
        async ([s, thrown]) => {
          const res = toErrorResponse(thrown);
          expect(res.status).toBe(500);
          const text = await res.text();
          expect(JSON.parse(text)).toEqual(INTERNAL_ERROR_BODY);
          expect(text).toBe(JSON.stringify(INTERNAL_ERROR_BODY));
          for (const value of secretStrings(s)) expect(text).not.toContain(value);
          for (const [name, value] of res.headers) {
            for (const v of secretStrings(s)) {
              expect(name).not.toContain(v);
              expect(value).not.toContain(v);
            }
          }
        },
      ),
      RUNS,
    );
  });
});

// ---------------------------------------------------------------------------------------------
// 2. ApiError subclasses

type Expected = { status: number; code: string; message: string; fields?: string[] };

const fieldName = fc.stringMatching(/^(params|query|body)(\.[a-zA-Z][a-zA-Z0-9]{0,8}){0,2}$/);

/** Every ApiError subclass with its expected public body. */
const apiErrorCase: fc.Arbitrary<{ err: ApiError; want: Expected }> = fc.oneof(
  ...(
    [
      [() => new PayloadTooLarge(), 413, "payload_too_large", "Request body is too large."],
      [
        () => new OriginNotAllowed(),
        403,
        "origin_not_allowed",
        "This origin is not allowed for the project.",
      ],
      [() => new Unauthorized(), 401, "unauthorized", "Authentication required."],
      [
        () => new InvalidPageUrlError(),
        400,
        "invalid_page_url",
        "The page URL is invalid.",
        ["pageUrl"],
      ],
      [
        () => new PageOriginNotAllowed(),
        400,
        "page_origin_not_allowed",
        "The page URL origin is not allowed for the project.",
        ["pageUrl"],
      ],
      [() => new InvalidAnchorError(), 400, "invalid_anchor", "The anchor is invalid.", ["anchor"]],
      [() => new NotFound(), 404, "not_found", "Not found"],
      [() => new Forbidden(), 403, "forbidden", "You do not have permission to do this."],
      [() => new ProjectArchived(), 409, "project_archived", "This project is archived."],
      [
        () => new StatusConflict(),
        409,
        "status_conflict",
        "The status was changed by someone else. Reload and try again.",
      ],
      [
        () => new InviteInvalid(),
        410,
        "invite_invalid",
        "This invite link is invalid or has expired.",
      ],
      [
        () => new InviteEmailMismatch(),
        403,
        "forbidden",
        "This invite was sent to a different email address.",
      ],
      [() => new LastOwner(), 409, "last_owner", "A project must keep at least one owner."],
      [
        () => new ProjectNotCreated(),
        500,
        "project_not_created",
        "The project was not created. Please try again.",
      ],
      [
        () => new RegistrationFailed(),
        400,
        "registration_failed",
        "We could not create an account with these details.",
      ],
    ] as [() => ApiError, number, string, string, string[]?][]
  ).map(([make, status, code, message, fields]) =>
    fc.constant(null).map(() => ({
      err: make(),
      want: { status, code, message, ...(fields ? { fields } : {}) },
    })),
  ),
  fc.uniqueArray(fieldName, { minLength: 1, maxLength: 5 }).map((fields) => ({
    err: new ValidationFailed(fields) as ApiError,
    want: { status: 400, code: "validation_failed", message: "Some fields are invalid.", fields },
  })),
  fc.integer({ min: 1, max: 60 }).map((n) => ({
    err: new RateLimited(n) as ApiError,
    want: {
      status: 429,
      code: "rate_limited",
      message: `Too many changes. Try again in ${n} second${n === 1 ? "" : "s"}.`,
    },
  })),
);

describe("Property 48: toErrorResponse on ApiErrors", () => {
  it("returns only the known code, the fixed message and field names", async () => {
    await fc.assert(
      fc.asyncProperty(apiErrorCase, secretBundle, async ({ err, want }, s) => {
        // Internals attached after construction must not reach the body.
        err.stack = `ApiError: ${s.sql}\n    at x (${s.env})`;
        Object.assign(err, { meta: { token: s.token }, cause: new Error(s.hash) });

        const res = toErrorResponse(err);
        expect(res.status).toBe(want.status);
        const text = await res.text();
        const body = JSON.parse(text) as { error: Record<string, unknown> };
        expect(Object.keys(body)).toEqual(["error"]);
        const allowedKeys = want.fields ? ["code", "message", "fields"] : ["code", "message"];
        expect(Object.keys(body.error).sort()).toEqual([...allowedKeys].sort());
        expect(API_ERROR_CODES).toContain(body.error.code);
        const { status: _status, ...wantBody } = want;
        expect(body.error).toEqual(wantBody);
        for (const value of secretStrings(s)) expect(text).not.toContain(value);
      }),
      RUNS,
    );
  });
});

// ---------------------------------------------------------------------------------------------
// 3. defineRoute: generic 500 and a log without request secrets

describe("Property 48: defineRoute crash handling", () => {
  let lines: string[] = [];
  beforeEach(() => {
    lines = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      lines.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const requestSecrets = fc.record({
    bodyValue: secret("bodysecret_"),
    authToken: secret("bearersecret_"),
    cookieValue: secret("cookiesecret_"),
    queryValue: secret("querysecret_"),
    headerValue: secret("headersecret_"),
  });

  it("answers with the generic 500 and logs only the request ID, route and error", async () => {
    await fc.assert(
      fc.asyncProperty(
        secretBundle.chain((s) => fc.tuple(fc.constant(s), thrownValue(s))),
        requestSecrets,
        fc.boolean(),
        async ([, thrown], rs, viaHandler) => {
          lines = [];
          // The default logger (`logRequestError`) is under test, so `logError` is not replaced.
          const deps: Partial<RouteDeps> = {
            now: () => now,
            appUrl: () => appUrl,
            readProjectOrigins: async () => null,
            readMembership: async () => ({
              role: "OWNER",
              project: { id: projectId, archivedAt: null },
            }),
            readResource: async () => true,
            sessionUserId: async () => userId,
            rateLimit: async (_u, _n, write) => write(),
          };
          if (!viaHandler) {
            // The crash happens inside the Permission_Guard's Membership read.
            deps.readMembership = async () => {
              throw thrown;
            };
          }
          const route = defineRoute(
            {
              op: "feedback.create",
              rateLimit: true,
              params: ProjectParams,
              body: z.object({ title: z.string(), note: z.string() }),
              handler: () => {
                throw thrown;
              },
            },
            deps,
          );
          const path = `/api/projects/${projectId}/feedback`;
          const req = new Request(`${appUrl}${path}?token=${rs.queryValue}`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${rs.authToken}`,
              cookie: `authjs.session-token=${rs.cookieValue}; other=${rs.cookieValue}`,
              "x-api-key": rs.headerValue,
            },
            body: JSON.stringify({ title: rs.bodyValue, note: `password=${rs.bodyValue}` }),
          });
          const res = await route(req, { params: Promise.resolve({ projectId }) });

          expect(res.status).toBe(500);
          const requestId = res.headers.get("x-request-id");
          expect(requestId).toMatch(UUID_RE);
          const text = await res.text();
          expect(text).toBe(JSON.stringify(INTERNAL_ERROR_BODY));

          const logged = lines.join("\n");
          expect(logged).toContain(requestId as string);
          expect(logged).toContain(`POST ${path}`);
          for (const value of Object.values(rs)) {
            expect(text).not.toContain(value);
            expect(logged).not.toContain(value);
          }
        },
      ),
      RUNS,
    );
  });
});

// ---------------------------------------------------------------------------------------------
// 4. One Not_Found_Response for every 404

describe("Property 48: Not_Found_Response", () => {
  it("is byte-identical for a missing Project, a non-member and a foreign resource", async () => {
    const reference = await notFound().text();
    expect(reference).toBe(JSON.stringify({ error: { code: "not_found", message: "Not found" } }));

    await fc.assert(
      fc.asyncProperty(
        fc.uuid({ version: 4 }),
        fc.uuid({ version: 4 }),
        fc.constantFrom<MembershipRow["role"]>("OWNER", "MEMBER", "REVIEWER"),
        async (missingProjectId, feedbackId, role) => {
          fc.pre(missingProjectId !== projectId && missingProjectId !== otherProjectId);
          // `memberOf` is the one Project the User belongs to; feedback lives in `otherProjectId`.
          const routeFor = (memberOf: string | null) =>
            defineRoute(
              {
                op: "feedback.view",
                params: FeedbackParams,
                resource: (p) => ({ kind: "feedback", id: p.feedbackId }),
                handler: () => json({ ok: true }),
              },
              {
                now: () => now,
                appUrl: () => appUrl,
                readProjectOrigins: async () => null,
                readMembership: async (pid) =>
                  memberOf !== null && pid === memberOf
                    ? { role, project: { id: pid, archivedAt: null } }
                    : null,
                readResource: async (pid, _kind, id) => id === feedbackId && pid === otherProjectId,
                sessionUserId: async () => userId,
                logError: (_id, err) => {
                  throw err;
                },
              },
            );
          const send = (memberOf: string | null, pid: string) =>
            routeFor(memberOf)(
              new Request(`${appUrl}/api/projects/${pid}/feedback/${feedbackId}`),
              { params: Promise.resolve({ projectId: pid, feedbackId }) },
            );

          const responses = await Promise.all([
            send(projectId, missingProjectId), // Project does not exist.
            send(null, projectId), // Not a member.
            send(projectId, projectId), // Feedback belongs to another Project.
          ]);
          for (const res of responses) {
            expect(res.status).toBe(404);
            expect(res.headers.get("content-type")).toBe(notFound().headers.get("content-type"));
            const text = await res.text();
            expect(text).toBe(reference);
            expect(text).not.toContain(feedbackId);
            expect(text).not.toContain(missingProjectId);
          }
        },
      ),
      RUNS,
    );
  });
});
