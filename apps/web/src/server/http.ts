// Route handler pipeline (design "Request pipeline"; Req 6.5, 8.3, 8.4, 9.3, 9.8, 31.2, 31.3).
//
// Every API route handler is wrapped by `defineRoute()`, which runs these steps in order and
// stops at the first failure:
//
//   1. Body over 64 KB                                  -> 413 (body never parsed)
//   2. Widget route with a cross-origin `Origin` header
//      that is not allowed for the path Project         -> 403, no CORS headers
//   3. No valid credential                              -> 401
//   4. Zod validation of path, query and body           -> 400 + field names
//   5. Not a member of the path Project                 -> 404 (fixed body)
//   6. Referenced resource not in the path Project      -> 404 (fixed body)
//   7. Role below the operation minimum                 -> 403
//   8. Write on an archived Project                     -> 409
//   9. Rate-limited write over the User's limit         -> 429 + Retry-After
//  10. Handler (for a rate-limited write, in the rate-limit transaction)
//
// Steps 5 to 8 are the Permission_Guard (`authorize` in guard.ts, ordered by `decideAccess`).
// Routes on one Feedback or Reply use `item` instead, which runs `requireItem` (ordered by
// `decideItemAccess`): the item replaces the resource, and Item_Author rules join the Role check.
// The credential comes from `selectCredential`: a cross-origin request is authenticated only by
// a Bearer Review_Token on a Widget route; a same-origin request (or one without `Origin`) by a
// Bearer Review_Token on a Widget route when the header is present, otherwise by the Session.
//
// Allowed Widget origins are echoed byte for byte in `Access-Control-Allow-Origin`, with
// `Vary: Origin`, on every response after step 2, errors included, so the Widget can read them.
// `*` and `Access-Control-Allow-Credentials` are never sent (Req 9.5). `definePreflight` gives
// every Widget route its `OPTIONS` handler. The header rules live in cors.ts; the rate limit
// lives in rate-limit.ts.
import { randomUUID } from "node:crypto";
import {
  PERMISSIONS,
  UuidSchema,
  fieldErrors,
  isOriginAllowed,
  searchParamsToRecord,
} from "@pinpoint/shared";
import type { ErrorResponse, ItemOperation, Operation } from "@pinpoint/shared";
import type { z } from "zod";
import {
  PREFLIGHT_ALLOW_HEADERS,
  PREFLIGHT_MAX_AGE_SECONDS,
  applyCorsHeaders,
  corsDecision,
  preflightHeaders,
  preflightResponse,
  stripCorsHeaders,
} from "./cors";
import type { CorsDecision, ProjectOrigins } from "./cors";
import { getEnv } from "./env";
import { prismaRateLimiter } from "./rate-limit";
import type { WriteRateLimiter } from "./rate-limit";
import {
  ApiError,
  MarkupConflict,
  NotFound,
  OriginNotAllowed,
  PayloadTooLarge,
  Unauthorized,
  ValidationFailed,
  VersionConflict,
} from "./errors";
import {
  ARCHIVED_READ_ONLY_OPERATIONS,
  authorize,
  prismaItemReader,
  prismaMembershipReader,
  prismaResourceReader,
  principalFromBearer,
  requireItem,
} from "./guard";
import type {
  ItemContext,
  ItemIds,
  ItemKind,
  ItemReader,
  MemberContext,
  MembershipReader,
  Principal,
  ResourceReader,
  ResourceRef,
} from "./guard";

/** Largest accepted request body: 65,536 bytes (Req 31.3). */
export const MAX_BODY_BYTES = 65_536;

// ---------------------------------------------------------------------------------------------
// Responses

export function json(data: unknown, init?: ResponseInit): Response {
  return Response.json(data, init);
}

/** The one body of every unhandled error: 500 with a fixed, generic message (Req 31.8). */
export const INTERNAL_ERROR_BODY: Readonly<ErrorResponse> = Object.freeze({
  error: Object.freeze({ code: "internal", message: "Something went wrong." }),
});

/**
 * Maps a thrown value to a response. Only `ApiError`s keep their code, fixed message and field
 * names; anything else is a generic 500, so no error detail reaches the client (Req 31.7, 31.8).
 */
export function toErrorResponse(err: unknown): Response {
  if (err instanceof ApiError) {
    const body: ErrorResponse & { current?: unknown } = {
      error: { code: err.code, message: err.publicMessage },
    };
    if (err.fields !== undefined) body.error.fields = [...err.fields];
    // A Content_Edit conflict also returns the item as currently stored (Req 9.12).
    if (err instanceof VersionConflict) body.current = err.current;
    // Only `markup_conflict` carries the current Feedback (annotation-tools Req 20.7).
    if (err instanceof MarkupConflict) body.error.current = err.current;
    return json(body, { status: err.status, headers: err.headers });
  }
  return json(INTERNAL_ERROR_BODY, { status: 500 });
}

// ---------------------------------------------------------------------------------------------
// Server logs

/**
 * `METHOD /path` of a request for the server log: no query string, and the Invite token segment
 * of `/api/invites/:token` replaced, because the token is a credential (Req 22.9).
 */
export function routeLabel(req: Request): string {
  let path: string;
  try {
    path = new URL(req.url).pathname;
  } catch {
    path = "(invalid url)";
  }
  return `${req.method} ${path.replace(/^(\/api\/invites\/)[^/]+/, "$1[token]")}`;
}

/** What the server log records about a thrown value. */
export type LoggedError = { name: string; message: string; stack?: string; code?: string };

/**
 * The name, message, stack and string `code` of a thrown value, and nothing else: no request
 * body, header, cookie or token is ever passed in, and other properties of the error (such as
 * Prisma `meta`) are dropped. A Prisma validation error repeats the query arguments in its
 * message, which can include request input, so only its stack frames are kept.
 */
export function describeErrorForLog(err: unknown): LoggedError {
  if (!(err instanceof Error)) return { name: "NonError", message: typeof err };
  const entry: LoggedError = { name: err.name, message: err.message };
  if (err.stack !== undefined) entry.stack = err.stack;
  const code = (err as { code?: unknown }).code;
  if (typeof code === "string") entry.code = code;
  if (err.name === "PrismaClientValidationError") {
    entry.message = "Invalid Prisma query (arguments omitted from the log).";
    if (entry.stack !== undefined) {
      entry.stack = entry.stack
        .split("\n")
        .filter((line) => /^\s+at /.test(line))
        .join("\n");
    }
  }
  return entry;
}

/** Default server logger: request ID, route and `describeErrorForLog` output (Req 31.7). */
export function logRequestError(requestId: string, err: unknown, route?: string): void {
  console.error(
    `[api] request ${requestId}${route === undefined ? "" : ` ${route}`} failed`,
    describeErrorForLog(err),
  );
}

/** The one Not_Found_Response: 404 `{ error: { code: "not_found", message: "Not found" } }`. */
export function notFound(): Response {
  return toErrorResponse(new NotFound());
}

// ---------------------------------------------------------------------------------------------
// Body cap

/**
 * Reads the raw body, failing with 413 as soon as it exceeds `limit` bytes. A declared
 * `Content-Length` over the limit fails before any byte is read; otherwise the streamed bytes
 * are counted, so a missing or false header does not bypass the cap.
 */
export async function readBodyCapped(
  req: Request,
  limit: number = MAX_BODY_BYTES,
): Promise<Uint8Array> {
  const declared = req.headers.get("content-length");
  if (declared !== null && /^\s*\d+\s*$/.test(declared) && Number(declared) > limit) {
    throw new PayloadTooLarge();
  }
  if (req.body === null) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      throw new PayloadTooLarge();
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

// ---------------------------------------------------------------------------------------------
// CORS and principal selection

export type { ProjectOrigins };
export { PREFLIGHT_ALLOW_HEADERS, PREFLIGHT_MAX_AGE_SECONDS };

/**
 * The Origin allowed for this response, or null when there is no `Origin` header (Req 9.9).
 * Throws 403 when the origin is not allowed or the Project does not exist (Req 9.4).
 */
export function allowedCorsOrigin(
  origin: string | null,
  project: ProjectOrigins | null,
): string | null {
  const decision = corsDecision(origin, project);
  if (decision.kind === "denied") throw new OriginNotAllowed();
  return decision.kind === "allowed" ? decision.origin : null;
}

/**
 * Copies `res` with the request ID, and for Widget routes `Vary: Origin` plus the exact allowed
 * origin. Strips any CORS credential or wildcard header a handler may have set (Req 9.3, 9.5).
 */
export function finalizeResponse(
  res: Response,
  requestId: string,
  widget: boolean,
  corsOrigin: string | null,
): Response {
  const headers = new Headers(res.headers);
  if (widget) applyCorsHeaders(headers, corsOrigin);
  else stripCorsHeaders(headers);
  headers.set("x-request-id", requestId);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

/**
 * Session cookies count only when the request has no `Origin` or comes from the Pinpoint_App
 * origin. A cross-origin request is authenticated by the Bearer Review_Token only (Req 9.8).
 */
export function sessionAllowed(origin: string | null, appUrl: string): boolean {
  return origin === null || isOriginAllowed(origin, appUrl, []);
}

export type CredentialSource = "bearer" | "session" | "none";

/**
 * Which credential authenticates the request (Req 6.10, 8.3, 9.8):
 * - a Widget route with a path Project and an `Authorization` header uses the Bearer
 *   Review_Token, from any origin;
 * - otherwise a request without `Origin` or from the Pinpoint_App origin uses the Session;
 * - otherwise (cross-origin, no Bearer) there is no credential, and Session cookies are ignored.
 * A present but invalid Bearer header gives 401; it never falls back to the Session.
 */
export function selectCredential(input: {
  widget: boolean;
  pathProjectId: string | null;
  authorization: string | null;
  origin: string | null;
  appUrl: string;
}): CredentialSource {
  if (input.widget && input.pathProjectId !== null && input.authorization !== null) {
    return "bearer";
  }
  return sessionAllowed(input.origin, input.appUrl) ? "session" : "none";
}

// ---------------------------------------------------------------------------------------------
// defineRoute

export type AuthMode = "required" | "none";

type Parsed<S> = S extends z.ZodType ? z.output<S> : undefined;

/**
 * Chooses the operation from the validated path and body, for routes whose minimum Role depends
 * on the request, such as `PATCH feedback` (Status change or reattach).
 */
export type OperationSelector<P = unknown, B = unknown> = (input: {
  params: P;
  body: B;
}) => Operation;

/**
 * The item-level guard of a route on one Feedback or Reply (feedback-improvements Req 16.2,
 * 16.3): `requireItem` with this operation, instead of the Role-only `op` check.
 */
export type ItemGuard = {
  kind: ItemKind;
  ids: ItemIds;
  op: ItemOperation | Operation;
  /** True only for `GET feedback/:id`, both history endpoints and the deleted list (Req 15). */
  ownerReadsDeleted?: boolean;
  /** Reject with 409 when the Project is archived (Req 13.11, 14.9). */
  write?: boolean;
};

/** Chooses the item guard from the validated path and body. */
export type ItemSelector<P = unknown, B = unknown> = (input: { params: P; body: B }) => ItemGuard;

export type RouteContext<P, Q, B, Op, A extends AuthMode, It = undefined> = {
  req: Request;
  requestId: string;
  now: Date;
  params: P;
  query: Q;
  body: B;
  principal: A extends "none" ? null : Principal;
  /** The principal's current Membership of the path Project; set when `op` or `item` is given. */
  member: [Op] extends [undefined]
    ? [It] extends [undefined]
      ? null
      : MemberContext
    : MemberContext;
  /** The item guard result (Role, Item_Author, deleted); set when `item` is given. */
  item: [It] extends [undefined] ? null : ItemContext;
};

export type RouteConfig<
  PS extends z.ZodType | undefined,
  QS extends z.ZodType | undefined,
  BS extends z.ZodType | undefined,
  Op extends Operation | OperationSelector<Parsed<PS>, Parsed<BS>> | undefined,
  A extends AuthMode,
  It extends ItemSelector<Parsed<PS>, Parsed<BS>> | undefined = undefined,
> = {
  /**
   * A Widget route under `/api/projects/:projectId`: accepts a Review_Token for that Project and
   * applies the CORS allow-list (Req 9.1).
   */
  widget?: boolean;
  /** Defaults to "required". */
  auth?: A;
  /**
   * Requires Membership of `params.projectId` with at least `PERMISSIONS[op]`. Operations in
   * `ARCHIVED_READ_ONLY_OPERATIONS` also get 409 on an archived Project (Req 5.7). A function
   * chooses the operation from the validated path and body, after validation and before the
   * Permission_Guard. Annotate its parameter (or pass a named function) so `Op` is inferred.
   */
  op?: Op;
  /**
   * The Page, Feedback, Reply or Invite named by the path, checked against the path Project
   * after Membership and before the Role check (Req 6.7, 6.8). Needs `op`.
   */
  resource?: (params: Parsed<PS>) => ResourceRef | null;
  /**
   * Runs the item guard `requireItem` for one Feedback or Reply instead of `op` (Req 16.2,
   * 16.3): Membership, item exists and is visible (404), Role and Item_Author rules (403),
   * archived (409), before the rate limit. Not combined with `op` or `resource`. Annotate the
   * selector's parameter so `It` is inferred.
   */
  item?: It;
  /**
   * Counts the request against the principal's write limit (Req 31.4): checked after the
   * Permission_Guard, 429 with `Retry-After` when over, and the handler runs inside the
   * rate-limit transaction. Needs authentication.
   */
  rateLimit?: boolean;
  params?: PS;
  query?: QS;
  body?: BS;
  handler: (
    ctx: RouteContext<Parsed<PS>, Parsed<QS>, Parsed<BS>, Op, A, It>,
  ) => Response | Promise<Response>;
};

/** Everything the pipeline reads from outside the request. Tests replace these. */
export type RouteDeps = {
  now: () => Date;
  appUrl: () => string;
  reviewTokenSecret: () => string;
  readProjectOrigins: (projectId: string) => Promise<ProjectOrigins | null>;
  readMembership: MembershipReader;
  readResource: ResourceReader;
  /** Reads one Feedback or Reply for routes with `item`. */
  readItem: ItemReader;
  /** User ID of an active Session (cookie plus Session row), or null. */
  sessionUserId: (req: Request) => Promise<string | null>;
  /** Write limit for routes with `rateLimit: true`. */
  rateLimit: WriteRateLimiter;
  /**
   * Logs an unhandled error. Receives only the request ID, the error and `routeLabel(req)`;
   * never the request body, headers, cookies or tokens (Req 31.7).
   */
  logError: (requestId: string, err: unknown, route?: string) => void;
};

/**
 * The path `projectId` when it is a UUID, else null. Checked before the CORS origin lookup, the
 * only read that runs before Zod validation, so a malformed path never reaches the database
 * (Req 31.1); a malformed id is treated like a missing Project.
 */
function pathProjectIdForLookup(projectId: string | null): string | null {
  return projectId !== null && UuidSchema.safeParse(projectId).success ? projectId : null;
}

const prismaProjectOrigins: RouteDeps["readProjectOrigins"] = async (projectId) => {
  if (!UuidSchema.safeParse(projectId).success) return null;
  const { prisma } = await import("./db");
  return prisma.project.findUnique({
    where: { id: projectId },
    select: { baseUrl: true, allowedOrigins: true },
  });
};

export const defaultRouteDeps: RouteDeps = {
  now: () => new Date(),
  appUrl: () => getEnv().APP_URL,
  reviewTokenSecret: () => getEnv().AUTH_SECRET,
  readProjectOrigins: prismaProjectOrigins,
  readMembership: prismaMembershipReader,
  readResource: prismaResourceReader,
  readItem: prismaItemReader,
  sessionUserId: async () => {
    // Imported lazily so tests and pure modules do not load next-auth. `auth()` reads the
    // cookie of the current request through `next/headers`.
    const { getCurrentUser } = await import("./auth");
    return (await getCurrentUser())?.id ?? null;
  },
  rateLimit: prismaRateLimiter,
  // The request ID, route and error name, message and stack go to the server log; the request
  // body never does (Req 31.7).
  logError: logRequestError,
};

// ---------------------------------------------------------------------------------------------
// Handler registry

/** How a handler was built, recorded so the route inventory test can audit every route file. */
export type PipelineRouteInfo =
  | { kind: "preflight"; methods: readonly string[] }
  | {
      kind: "route";
      params: z.ZodType | undefined;
      query: z.ZodType | undefined;
      body: z.ZodType | undefined;
      /** Whether the route counts toward the write rate limit (MVP Req 31.4). */
      rateLimit: boolean;
    };

const pipelineHandlers = new WeakMap<RouteHandler, PipelineRouteInfo>();

/** The `defineRoute` or `definePreflight` record of `handler`, or undefined for anything else. */
export function pipelineRouteInfo(handler: unknown): PipelineRouteInfo | undefined {
  return typeof handler === "function" ? pipelineHandlers.get(handler as RouteHandler) : undefined;
}

// ---------------------------------------------------------------------------------------------
// Preflight

/**
 * `OPTIONS` handler for a Widget route; `methods` are the other methods the route file exports.
 * No authentication and no body read. Always 204; the `Access-Control-Allow-*` headers and the
 * max age are present only when the `Origin` is allowed for the path Project (Req 9.6, 9.7).
 */
export function definePreflight(
  methods: readonly string[],
  deps: Partial<RouteDeps> = {},
): RouteHandler {
  const d: RouteDeps = { ...defaultRouteDeps, ...deps };
  preflightHeaders(methods); // Fails at module load for an empty method list.
  const handler: RouteHandler = async (req, context) => {
    const requestId = randomUUID();
    const origin = req.headers.get("origin");
    let decision: CorsDecision = corsDecision(origin, null);
    try {
      const rawParams = (await context?.params) ?? {};
      const projectId = pathProjectIdForLookup(
        typeof rawParams.projectId === "string" ? rawParams.projectId : null,
      );
      if (origin !== null) {
        // A missing or malformed path Project is never read and is denied like an unknown one.
        decision = corsDecision(
          origin,
          projectId === null ? null : await d.readProjectOrigins(projectId),
        );
      }
    } catch (err) {
      // A failed lookup answers like a denied origin: 204 without `Access-Control-Allow-*`.
      decision = { kind: "denied" };
      d.logError(requestId, err, routeLabel(req));
    }
    return preflightResponse(decision, methods, { "x-request-id": requestId });
  };
  pipelineHandlers.set(handler, { kind: "preflight", methods: [...methods] });
  return handler;
}

/** Next.js route handler: `(request, { params: Promise<...> })`. */
export type RouteHandler = (
  req: Request,
  context?: { params?: Promise<Record<string, string | string[] | undefined>> },
) => Promise<Response>;

function parseWith(
  schema: z.ZodType | undefined,
  input: unknown,
  rootName: string,
  fields: string[],
): unknown {
  if (!schema) return undefined;
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  fields.push(...fieldErrors(result.error, rootName));
  return undefined;
}

function parseJsonBody(bytes: Uint8Array): { ok: true; value: unknown } | { ok: false } {
  if (bytes.byteLength === 0) return { ok: true, value: undefined };
  try {
    return { ok: true, value: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) };
  } catch {
    return { ok: false };
  }
}

export function defineRoute<
  PS extends z.ZodType | undefined = undefined,
  QS extends z.ZodType | undefined = undefined,
  BS extends z.ZodType | undefined = undefined,
  Op extends Operation | OperationSelector<Parsed<PS>, Parsed<BS>> | undefined = undefined,
  A extends AuthMode = "required",
  It extends ItemSelector<Parsed<PS>, Parsed<BS>> | undefined = undefined,
>(config: RouteConfig<PS, QS, BS, Op, A, It>, deps: Partial<RouteDeps> = {}): RouteHandler {
  const d: RouteDeps = { ...defaultRouteDeps, ...deps };
  const widget = config.widget === true;
  const authRequired = config.auth !== "none";
  if ((config.op !== undefined || config.item !== undefined) && !authRequired) {
    throw new Error("defineRoute: an operation check needs authentication");
  }
  if (config.item !== undefined && (config.op !== undefined || config.resource !== undefined)) {
    throw new Error("defineRoute: an item check replaces the operation and resource checks");
  }
  if (config.resource !== undefined && config.op === undefined) {
    throw new Error("defineRoute: a resource check needs an operation");
  }
  if (config.rateLimit === true && !authRequired) {
    throw new Error("defineRoute: a rate limit needs authentication");
  }

  const handler: RouteHandler = async (req, context) => {
    const requestId = randomUUID();
    let corsOrigin: string | null = null;
    try {
      // 1. Body cap, before anything else reads the request (Req 31.3).
      const rawBody = await readBodyCapped(req);
      const rawParams = (await context?.params) ?? {};
      const pathProjectId = typeof rawParams.projectId === "string" ? rawParams.projectId : null;
      const origin = req.headers.get("origin");

      // 2. CORS origin check: the only read before the Permission_Guard (Req 9.3, 9.4).
      // Same-origin requests from the Pinpoint_App (Review_Workspace, Dashboard) are not
      // cross-origin, so the allow-list does not apply and no CORS headers are added.
      const sameOrigin = origin !== null && isOriginAllowed(origin, d.appUrl(), []);
      if (widget && origin !== null && !sameOrigin) {
        // A malformed path `projectId` is never read; it is denied like an unknown Project.
        const lookupId = pathProjectIdForLookup(pathProjectId);
        const project = lookupId === null ? null : await d.readProjectOrigins(lookupId);
        corsOrigin = allowedCorsOrigin(origin, project);
      }

      const now = d.now();

      // 3. Authentication (Req 6.10, 8.3, 8.4, 9.8).
      let principal: Principal | null = null;
      if (authRequired) {
        const authorization = req.headers.get("authorization");
        const source = selectCredential({
          widget,
          pathProjectId,
          authorization,
          origin,
          appUrl: d.appUrl(),
        });
        if (source === "bearer" && pathProjectId !== null) {
          principal = await principalFromBearer(authorization, pathProjectId, now, {
            secret: d.reviewTokenSecret(),
          });
        } else if (source === "session") {
          const userId = await d.sessionUserId(req);
          if (userId !== null) principal = { userId, via: "session" };
        }
        if (principal === null) throw new Unauthorized();
      }

      // 4. Validation of path, query and body; invalid field names are reported (Req 31.2).
      const fields: string[] = [];
      const params = parseWith(config.params, rawParams, "params", fields);
      const query = parseWith(
        config.query,
        searchParamsToRecord(new URL(req.url).searchParams),
        "query",
        fields,
      );
      let body: unknown;
      if (config.body) {
        const parsedJson = parseJsonBody(rawBody);
        if (parsedJson.ok) body = parseWith(config.body, parsedJson.value, "body", fields);
        else fields.push("body");
      }
      if (fields.length > 0) throw new ValidationFailed([...new Set(fields)]);

      // 5 to 8. Permission_Guard: Membership (404), resource (404), Role (403), archived (409),
      // with Membership read at request time (Req 5.7, 6.4 to 6.8, 6.13, 8.5).
      let member: MemberContext | null = null;
      let item: ItemContext | null = null;
      if (config.item !== undefined && principal !== null) {
        const projectId = (params as { projectId?: unknown } | undefined)?.projectId;
        if (typeof projectId !== "string") {
          throw new Error("defineRoute: an item check needs a projectId path parameter");
        }
        const spec = (config.item as ItemSelector<Parsed<PS>, Parsed<BS>>)({
          params: params as Parsed<PS>,
          body: body as Parsed<BS>,
        });
        item = await requireItem(
          principal,
          projectId,
          spec.kind,
          spec.ids,
          spec.op,
          { ownerReadsDeleted: spec.ownerReadsDeleted === true, write: spec.write === true },
          { readMembership: d.readMembership, readItem: d.readItem },
        );
        member = item;
      }
      if (config.op !== undefined && principal !== null) {
        const projectId = (params as { projectId?: unknown } | undefined)?.projectId;
        if (typeof projectId !== "string") {
          throw new Error("defineRoute: an operation check needs a projectId path parameter");
        }
        const op: Operation =
          typeof config.op === "function"
            ? (config.op as OperationSelector<Parsed<PS>, Parsed<BS>>)({
                params: params as Parsed<PS>,
                body: body as Parsed<BS>,
              })
            : (config.op as Operation);
        member = await authorize(
          principal,
          projectId,
          {
            minRole: PERMISSIONS[op],
            resource: config.resource?.(params as Parsed<PS>) ?? null,
            write: ARCHIVED_READ_ONLY_OPERATIONS.has(op),
          },
          { readMembership: d.readMembership, readResource: d.readResource },
        );
      }

      const ctx = {
        req,
        requestId,
        now,
        params,
        query,
        body,
        principal,
        member,
        item,
      } as RouteContext<Parsed<PS>, Parsed<QS>, Parsed<BS>, Op, A, It>;
      // 9 and 10. Rate limit (429), then the handler. A rate-limited handler runs in the
      // rate-limit transaction, so a rejected or failed request writes nothing (Req 31.4, 31.8).
      const run = async () => config.handler(ctx);
      const res =
        config.rateLimit === true && principal !== null
          ? await d.rateLimit(principal.userId, now, run)
          : await run();
      return finalizeResponse(res, requestId, widget, corsOrigin);
    } catch (err) {
      if (!(err instanceof ApiError)) d.logError(requestId, err, routeLabel(req));
      return finalizeResponse(toErrorResponse(err), requestId, widget, corsOrigin);
    }
  };
  pipelineHandlers.set(handler, {
    kind: "route",
    params: config.params,
    query: config.query,
    body: config.body,
    rateLimit: config.rateLimit === true,
  });
  return handler;
}
