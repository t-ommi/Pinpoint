// ApiClient Host_Interface over `fetch` (Req 2.4, 8.7, 10.3, 10.7). Every request goes to the
// API origin derived from the script `src`, carries the Review_Token as `Authorization: Bearer`
// and sends no cookies. Responses map to `ApiResult` kinds; a 401 clears the stored token.
// A stale `expectedVersion` (409 `version_conflict`) becomes a `version_conflict` result carrying
// the server's current DTO (Req 9.12).
import type {
  ApiClient,
  ApiErrorKind,
  ApiResult,
  EditResult,
  MyRole,
  ThreadDTO,
} from "@pinpoint/annotation";
import { RoleSchema, type FeedbackDTO, type ReplyDTO, type RevisionDTO } from "@pinpoint/shared";

/** Timeouts in milliseconds. Feedback and Replies 15 s, reattach 10 s (design: error handling). */
export const TIMEOUTS = {
  read: 10_000,
  createFeedback: 15_000,
  createReply: 15_000,
  reattach: 10_000,
  setStatus: 10_000,
  setPriority: 10_000,
  edit: 15_000,
  delete: 10_000,
  patchMarkup: 10_000,
} as const;

export const NOT_SIGNED_IN_MESSAGE = "Sign in to continue.";

export interface ApiClientOptions {
  apiOrigin: string;
  projectId: string;
  fetch: typeof fetch;
  /** The stored Review_Token, or null when signed out. */
  getToken: () => string | null;
  /** Called on every HTTP 401, before the result is returned (Req 8.7). */
  onUnauthorized: () => void;
}

type Parser<T> = (data: unknown) => T | null;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const asFeedback: Parser<FeedbackDTO> = (v) =>
  isRecord(v) && typeof v.id === "string" && typeof v.title === "string"
    ? (v as unknown as FeedbackDTO)
    : null;

const asReply: Parser<ReplyDTO> = (v) =>
  isRecord(v) && typeof v.id === "string" && typeof v.body === "string"
    ? (v as unknown as ReplyDTO)
    : null;

/** Accepts `ListResponse<T>` (`{ items }`) and, for robustness, a bare array. */
function asList<T>(item: Parser<T>): Parser<T[]> {
  return (v) => {
    const raw = Array.isArray(v) ? v : isRecord(v) && Array.isArray(v.items) ? v.items : null;
    if (raw === null) return null;
    const out: T[] = [];
    for (const entry of raw) {
      const parsed = item(entry);
      if (parsed === null) return null;
      out.push(parsed);
    }
    return out;
  };
}

const asRevision: Parser<RevisionDTO> = (v) =>
  isRecord(v) && typeof v.version === "number" && typeof v.body === "string"
    ? (v as unknown as RevisionDTO)
    : null;

/** `{ role, userId }` from `GET /me`. */
const asMyRole: Parser<MyRole> = (v) => {
  if (!isRecord(v) || typeof v.userId !== "string" || v.userId === "") return null;
  const role = RoleSchema.safeParse(v.role);
  return role.success ? { role: role.data, userId: v.userId } : null;
};

/** Accepts only an empty success body, as for a 204. */
const asNoContent: Parser<void> = () => undefined;

const VERSION_CONFLICT_MESSAGE = "This item was changed elsewhere. Review it and try again.";

function kindForStatus(status: number): ApiErrorKind {
  switch (status) {
    case 400:
    case 413:
    case 422:
      return "validation";
    case 401:
      return "unauthorized";
    case 403:
      return "forbidden";
    case 404:
      return "not_found";
    case 409:
      return "conflict";
    case 429:
      return "rate_limited";
    default:
      return "server";
  }
}

const DEFAULT_MESSAGES: Record<ApiErrorKind, string> = {
  unauthorized: "Your sign-in has expired. Sign in again.",
  forbidden: "You do not have permission to do that.",
  not_found: "Not found.",
  validation: "Some fields are invalid.",
  conflict: "This project no longer accepts changes.",
  rate_limited: "Too many requests. Try again shortly.",
  server: "The server had a problem. Try again.",
  network: "Could not reach Pinpoint. Check your connection.",
  timeout: "The request timed out. Try again.",
};

/** Parses `Retry-After` given in seconds. HTTP-date values are not used by the API. */
function retryAfterSeconds(header: string | null): number | null {
  if (header === null) return null;
  const n = Number(header.trim());
  return Number.isFinite(n) && n >= 0 ? Math.ceil(n) : null;
}

function timeoutSignal(ms: number): AbortSignal {
  if (typeof AbortSignal.timeout === "function") return AbortSignal.timeout(ms);
  const controller = new AbortController();
  setTimeout(() => controller.abort(new DOMException("Timed out", "TimeoutError")), ms);
  return controller.signal;
}

async function readJson(res: Response): Promise<unknown> {
  if (res.status === 204) return null;
  try {
    return await res.json();
  } catch {
    return undefined;
  }
}

export function createApiClient(options: ApiClientOptions): ApiClient {
  const { apiOrigin, fetch: fetchImpl, getToken, onUnauthorized } = options;
  const base = `${apiOrigin}/api/projects/${encodeURIComponent(options.projectId)}`;

  /** A request plus the raw error code and body, for callers that inspect a failure further. */
  type Sent<T> = { result: ApiResult<T>; code?: string; data?: unknown };

  async function request<T>(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    parse: Parser<T>,
    timeoutMs: number,
    body?: unknown,
  ): Promise<ApiResult<T>> {
    return (await send(method, path, parse, timeoutMs, body)).result;
  }

  /** A Content_Edit: a 409 `version_conflict` with a valid `current` DTO becomes a typed result. */
  async function edit<T>(path: string, parse: Parser<T>, body: unknown): Promise<EditResult<T>> {
    const sent = await send("PATCH", path, parse, TIMEOUTS.edit, body);
    if (sent.result.ok || sent.code !== "version_conflict" || !isRecord(sent.data)) {
      return sent.result;
    }
    const current = parse(sent.data.current);
    if (current === null) return sent.result;
    return {
      ok: false,
      kind: "version_conflict",
      message: sent.result.message || VERSION_CONFLICT_MESSAGE,
      current,
    };
  }

  async function send<T>(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    parse: Parser<T>,
    timeoutMs: number,
    body?: unknown,
  ): Promise<Sent<T>> {
    const token = getToken();
    // No token: no request at all (Req 10.7).
    if (token === null) {
      return { result: { ok: false, kind: "unauthorized", message: NOT_SIGNED_IN_MESSAGE } };
    }
    const headers: Record<string, string> = {
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    let res: Response;
    try {
      res = await fetchImpl(base + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        credentials: "omit",
        mode: "cors",
        signal: timeoutSignal(timeoutMs),
      });
    } catch (e) {
      const name = e instanceof Error || e instanceof DOMException ? e.name : "";
      const kind: ApiErrorKind =
        name === "TimeoutError" || name === "AbortError" ? "timeout" : "network";
      return { result: { ok: false, kind, message: DEFAULT_MESSAGES[kind] } };
    }
    const data = await readJson(res);
    if (res.ok) {
      const parsed = parse(data);
      return {
        result:
          parsed === null
            ? { ok: false, kind: "server", message: "Unexpected response from Pinpoint." }
            : { ok: true, data: parsed },
      };
    }
    const kind = kindForStatus(res.status);
    if (kind === "unauthorized") onUnauthorized();
    const error = isRecord(data) && isRecord(data.error) ? data.error : {};
    let message =
      typeof error.message === "string" && error.message !== ""
        ? error.message
        : DEFAULT_MESSAGES[kind];
    if (kind === "rate_limited") {
      const wait = retryAfterSeconds(res.headers.get("Retry-After"));
      if (wait !== null) message = `Too many requests. Try again in ${wait} seconds.`;
    }
    const fields = Array.isArray(error.fields)
      ? error.fields.filter((f): f is string => typeof f === "string")
      : undefined;
    const code = typeof error.code === "string" ? error.code : undefined;
    const result: ApiResult<T> = { ok: false, kind, message };
    if (fields !== undefined) result.fields = fields;
    // A stale Markup version: the conflict carries the current Feedback (annotation-tools Req 20.9).
    if (code === "markup_conflict") {
      result.message = "Someone else changed this markup.";
      const current = asFeedback(error.current);
      if (current !== null) result.current = current;
    }
    return { result, code, data };
  }

  const feedbackPath = (id: string) => `/feedback/${encodeURIComponent(id)}`;
  const replyPath = (feedbackId: string, replyId: string) =>
    `${feedbackPath(feedbackId)}/replies/${encodeURIComponent(replyId)}`;

  return {
    listPageFeedback: (pageUrl) =>
      request(
        "GET",
        `/feedback?pageUrl=${encodeURIComponent(pageUrl)}`,
        asList(asFeedback),
        TIMEOUTS.read,
      ),
    createFeedback: (input) =>
      request("POST", "/feedback", asFeedback, TIMEOUTS.createFeedback, input),
    reattach: (feedbackId, anchor) =>
      request("PATCH", feedbackPath(feedbackId), asFeedback, TIMEOUTS.reattach, { anchor }),
    async getThread(feedbackId): Promise<ApiResult<ThreadDTO>> {
      const [feedback, replies] = await Promise.all([
        request("GET", feedbackPath(feedbackId), asFeedback, TIMEOUTS.read),
        request("GET", `${feedbackPath(feedbackId)}/replies`, asList(asReply), TIMEOUTS.read),
      ]);
      if (!feedback.ok) return feedback;
      if (!replies.ok) return replies;
      return { ok: true, data: { feedback: feedback.data, replies: replies.data } };
    },
    createReply: (feedbackId, body) =>
      request("POST", `${feedbackPath(feedbackId)}/replies`, asReply, TIMEOUTS.createReply, {
        body,
      }),
    setStatus: (feedbackId, status) =>
      request("PATCH", feedbackPath(feedbackId), asFeedback, TIMEOUTS.setStatus, { status }),
    setPriority: (feedbackId, priority) =>
      request("PATCH", feedbackPath(feedbackId), asFeedback, TIMEOUTS.setPriority, { priority }),
    editFeedback: (feedbackId, { title, body, category, expectedVersion }) =>
      edit(feedbackPath(feedbackId), asFeedback, { title, body, category, expectedVersion }),
    deleteFeedback: (feedbackId) =>
      request("DELETE", feedbackPath(feedbackId), asNoContent, TIMEOUTS.delete),
    editReply: (feedbackId, replyId, { body, expectedVersion }) =>
      edit(replyPath(feedbackId, replyId), asReply, { body, expectedVersion }),
    deleteReply: (feedbackId, replyId) =>
      request("DELETE", replyPath(feedbackId, replyId), asNoContent, TIMEOUTS.delete),
    getFeedbackHistory: (feedbackId) =>
      request("GET", `${feedbackPath(feedbackId)}/history`, asList(asRevision), TIMEOUTS.read),
    getReplyHistory: (feedbackId, replyId) =>
      request(
        "GET",
        `${replyPath(feedbackId, replyId)}/history`,
        asList(asRevision),
        TIMEOUTS.read,
      ),
    getMyRole: () => request("GET", "/me", asMyRole, TIMEOUTS.read),
    // Markup replace with a version check (annotation-tools Req 10.2, 17.6).
    patchMarkup: (feedbackId, patch) =>
      request("PATCH", feedbackPath(feedbackId), asFeedback, TIMEOUTS.patchMarkup, patch),
  };
}
