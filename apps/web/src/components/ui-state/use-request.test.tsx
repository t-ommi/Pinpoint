// @vitest-environment jsdom
// useRequest and API error mapping (Req 29.3): 15-second timeout, retry with the same arguments,
// cancellation on unmount and supersede, API error bodies mapped to messages.
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  REQUEST_ERROR_MESSAGES,
  REQUEST_TIMEOUT_MS,
  RequestFailure,
  fetchJson,
  requestErrorFromBody,
  useRequest,
} from "./use-request";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** A request that settles only when aborted, recording its signal. */
function hanging() {
  const signals: AbortSignal[] = [];
  const request = vi.fn(
    (signal: AbortSignal) =>
      new Promise<never>((_, reject) => {
        signals.push(signal);
        signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
      }),
  );
  return { request, signals };
}

describe("requestErrorFromBody", () => {
  it("uses the API message, code and fields for a client error", () => {
    const body = {
      error: { code: "validation_failed", message: "Invalid request.", fields: ["name", 3] },
    };
    expect(requestErrorFromBody(400, body)).toEqual({
      kind: "validation",
      message: "Invalid request.",
      status: 400,
      code: "validation_failed",
      fields: ["name"],
      retryAfterSeconds: undefined,
    });
  });

  it("uses a generic message for server errors and malformed bodies", () => {
    const server = requestErrorFromBody(500, { error: { code: "internal", message: "Boom" } });
    expect(server.message).toBe(REQUEST_ERROR_MESSAGES.server);
    expect(requestErrorFromBody(403, "nope").message).toBe(REQUEST_ERROR_MESSAGES.forbidden);
  });

  it("names the wait time for a rate limit", () => {
    expect(requestErrorFromBody(429, null, "30").message).toBe(
      "Too many requests. Try again in 30 seconds.",
    );
  });
});

describe("fetchJson", () => {
  it("throws a RequestFailure built from the response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({ error: { code: "not_found", message: "Not found." } }, { status: 404 }),
      ),
    );
    const failure = await fetchJson("/api/x").catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(RequestFailure);
    expect((failure as RequestFailure).info).toMatchObject({
      kind: "not_found",
      code: "not_found",
    });
  });
});

describe("useRequest", () => {
  it("loads immediately and reports success", async () => {
    const { result } = renderHook(() => useRequest(async () => ["a"], { immediate: true }));
    expect(result.current.state.status).toBe("loading");
    await waitFor(() => expect(result.current.state).toEqual({ status: "success", data: ["a"] }));
  });

  it("maps a network failure and retries with the same arguments", async () => {
    const request = vi
      .fn<(signal: AbortSignal, id: string) => Promise<string>>()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce("ok");
    const { result } = renderHook(() => useRequest(request));
    expect(result.current.state.status).toBe("idle");
    await act(() => result.current.run("f1"));
    expect(result.current.state).toMatchObject({
      status: "error",
      error: { kind: "network", message: REQUEST_ERROR_MESSAGES.network },
    });
    await act(() => result.current.retry());
    expect(request.mock.calls.map((call) => call[1])).toEqual(["f1", "f1"]);
    expect(result.current.state).toEqual({ status: "success", data: "ok" });
  });

  it("aborts and shows a timeout error after 15 seconds", async () => {
    vi.useFakeTimers();
    const { request, signals } = hanging();
    const { result } = renderHook(() => useRequest(request, { immediate: true }));
    act(() => vi.advanceTimersByTime(REQUEST_TIMEOUT_MS - 1));
    expect(result.current.state.status).toBe("loading");
    act(() => vi.advanceTimersByTime(1));
    expect(result.current.state).toMatchObject({ status: "error", error: { kind: "timeout" } });
    expect(signals[0]?.aborted).toBe(true);
  });

  it("aborts the request on unmount", () => {
    const { request, signals } = hanging();
    const { unmount } = renderHook(() => useRequest(request, { immediate: true }));
    unmount();
    expect(signals.at(-1)?.aborted).toBe(true);
  });

  it("lets only the latest run update state", async () => {
    let resolveFirst: (v: string) => void = () => {};
    const request = vi
      .fn<(signal: AbortSignal) => Promise<string>>()
      .mockImplementationOnce(() => new Promise((r) => (resolveFirst = r)))
      .mockResolvedValueOnce("second");
    const { result } = renderHook(() => useRequest(request));
    let first: Promise<unknown> = Promise.resolve();
    act(() => {
      first = result.current.run();
    });
    await act(() => result.current.run());
    resolveFirst("first");
    expect(await first).toBeNull();
    expect(request.mock.calls[0]?.[0].aborted).toBe(true);
    expect(result.current.state).toEqual({ status: "success", data: "second" });
  });
});
