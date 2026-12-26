"use client";
// Request state for one Dashboard area (design "Client error handling"; Req 29.1, 29.3). Each run
// gets its own AbortController. A run is aborted when it takes longer than 15 seconds (shown as a
// timeout error), when a newer run starts, and when the component unmounts. Only the latest run
// may update state, and nothing updates after unmount.
import { useCallback, useEffect, useRef, useState } from "react";

/** No response within 15 seconds counts as a failed request (Req 29.3). */
export const REQUEST_TIMEOUT_MS = 15_000;

export type RequestErrorKind =
  | "network"
  | "timeout"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "validation"
  | "conflict"
  | "rate_limited"
  | "server"
  | "unknown";

export interface RequestError {
  kind: RequestErrorKind;
  /** User-facing message, rendered as text. */
  message: string;
  /** HTTP status, when a response arrived. */
  status?: number;
  /** `error.code` from the API body. */
  code?: string;
  /** `error.fields` from the API body: names of invalid fields. */
  fields: readonly string[];
  retryAfterSeconds?: number;
}

export const REQUEST_ERROR_MESSAGES: Readonly<Record<RequestErrorKind, string>> = {
  network: "Could not reach the server. Check your connection and try again.",
  timeout: "The server did not respond in time. Try again.",
  unauthorized: "Your session has ended. Sign in again.",
  forbidden: "You do not have permission to do that.",
  not_found: "This item could not be found.",
  validation: "Some values are not valid. Check them and try again.",
  conflict: "This change could not be saved. Reload and try again.",
  rate_limited: "Too many requests. Try again later.",
  server: "Something went wrong on the server. Try again.",
  unknown: "Something went wrong. Try again.",
};

/** Thrown by `fetchJson` for a non-2xx response. */
export class RequestFailure extends Error {
  constructor(readonly info: RequestError) {
    super(info.message);
    this.name = "RequestFailure";
  }
}

export function errorKindForStatus(status: number): RequestErrorKind {
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 404 || status === 410) return "not_found";
  if (status === 400 || status === 413 || status === 422) return "validation";
  if (status === 409) return "conflict";
  if (status === 429) return "rate_limited";
  if (status >= 500) return "server";
  return "unknown";
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/**
 * Maps a status, an API error body (`{ error: { code, message, fields } }`) and a `Retry-After`
 * value to a RequestError. Client errors show the API's fixed message; server errors show a
 * generic message; a rate limit names the wait time.
 */
export function requestErrorFromBody(
  status: number,
  body: unknown,
  retryAfter: string | null = null,
): RequestError {
  const kind = errorKindForStatus(status);
  const error = isRecord(body) && isRecord(body.error) ? body.error : {};
  const code = typeof error.code === "string" ? error.code : undefined;
  const apiMessage = typeof error.message === "string" ? error.message.trim() : "";
  const fields = Array.isArray(error.fields)
    ? error.fields.filter((f): f is string => typeof f === "string")
    : [];
  const seconds = retryAfter === null ? NaN : Number.parseInt(retryAfter, 10);
  const retryAfterSeconds = Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined;

  let message: string;
  if (kind === "rate_limited") {
    message =
      retryAfterSeconds === undefined
        ? REQUEST_ERROR_MESSAGES.rate_limited
        : `Too many requests. Try again in ${retryAfterSeconds} second${retryAfterSeconds === 1 ? "" : "s"}.`;
  } else if (kind === "server" || kind === "unauthorized" || apiMessage === "") {
    message = REQUEST_ERROR_MESSAGES[kind];
  } else {
    message = apiMessage;
  }
  return { kind, message, status, code, fields, retryAfterSeconds };
}

export async function requestErrorFromResponse(res: Response): Promise<RequestError> {
  const body: unknown = await res.json().catch(() => null);
  return requestErrorFromBody(res.status, body, res.headers.get("Retry-After"));
}

/** Same-origin JSON request. Throws RequestFailure for non-2xx responses; 204 gives null. */
export async function fetchJson(input: string, init: RequestInit = {}): Promise<unknown> {
  const res = await fetch(input, { credentials: "same-origin", ...init });
  if (!res.ok) throw new RequestFailure(await requestErrorFromResponse(res));
  if (res.status === 204) return null;
  return res.json();
}

/** Any thrown value as a RequestError. `fetch` rejects with a TypeError when offline. */
export function toRequestError(error: unknown): RequestError {
  if (error instanceof RequestFailure) return error.info;
  const kind: RequestErrorKind = error instanceof TypeError ? "network" : "unknown";
  return { kind, message: REQUEST_ERROR_MESSAGES[kind], fields: [] };
}

export type RequestState<T> =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "success"; data: T }
  | { status: "error"; error: RequestError };

export interface UseRequestOptions {
  /** Run once on mount with no arguments. The first render is then "loading". */
  immediate?: boolean;
  timeoutMs?: number;
}

export interface UseRequestResult<T, A extends unknown[]> {
  state: RequestState<T>;
  /** Starts a run, aborting any run in flight. Resolves to the outcome, or null if cancelled. */
  run: (...args: A) => Promise<RequestState<T> | null>;
  /** Re-sends the last run's arguments (Req 29.3). */
  retry: () => Promise<RequestState<T> | null>;
  /** Aborts any run in flight and returns to "idle". */
  reset: () => void;
}

interface ActiveRun {
  controller: AbortController;
  timer: ReturnType<typeof setTimeout>;
}

export function useRequest<T, A extends unknown[] = []>(
  request: (signal: AbortSignal, ...args: A) => Promise<T>,
  options: UseRequestOptions = {},
): UseRequestResult<T, A> {
  const { immediate = false, timeoutMs = REQUEST_TIMEOUT_MS } = options;
  const [state, setState] = useState<RequestState<T>>(
    immediate ? { status: "loading" } : { status: "idle" },
  );
  const requestRef = useRef(request);
  const activeRef = useRef<ActiveRun | null>(null);
  const lastArgsRef = useRef<A | null>(null);

  // Declared before the immediate run, so that run sees the current `request`.
  useEffect(() => {
    requestRef.current = request;
  });

  const cancel = useCallback(() => {
    const active = activeRef.current;
    if (active === null) return;
    activeRef.current = null;
    clearTimeout(active.timer);
    active.controller.abort();
  }, []);

  const run = useCallback(
    (...args: A): Promise<RequestState<T> | null> => {
      cancel();
      lastArgsRef.current = args;
      const controller = new AbortController();
      return new Promise((resolve) => {
        const finish = (next: RequestState<T>) => {
          if (activeRef.current?.controller !== controller) return resolve(null);
          clearTimeout(activeRef.current.timer);
          activeRef.current = null;
          setState(next);
          resolve(next);
        };
        const timer = setTimeout(() => {
          finish({
            status: "error",
            error: { kind: "timeout", message: REQUEST_ERROR_MESSAGES.timeout, fields: [] },
          });
          controller.abort();
        }, timeoutMs);
        activeRef.current = { controller, timer };
        setState({ status: "loading" });
        requestRef.current(controller.signal, ...args).then(
          (data) => finish({ status: "success", data }),
          (error: unknown) => finish({ status: "error", error: toRequestError(error) }),
        );
      });
    },
    [cancel, timeoutMs],
  );

  const retry = useCallback(() => run(...(lastArgsRef.current ?? ([] as unknown as A))), [run]);

  const reset = useCallback(() => {
    cancel();
    setState({ status: "idle" });
  }, [cancel]);

  useEffect(() => {
    if (immediate) void run(...([] as unknown as A));
    return cancel;
  }, [immediate, run, cancel]);

  return { state, run, retry, reset };
}
