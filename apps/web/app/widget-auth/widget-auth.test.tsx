// @vitest-environment jsdom
// Sign-in popup page (Req 8.8, 8.9). A disallowed website origin shows the error and sends no
// Review_Token; an allowed origin gets the token posted to that exact origin, never "*".
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WidgetAuthDecision } from "@/server/widget-auth";

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  decideWidgetAuth: vi.fn(),
}));

vi.mock("@/server/auth", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/server/widget-auth", () => ({ decideWidgetAuth: mocks.decideWidgetAuth }));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`redirect ${path}`);
  },
}));

import WidgetAuthPage from "./page";
import { WidgetAuthClient } from "./widget-auth-client";

const userId = "11111111-1111-4111-8111-111111111111";
const projectId = "22222222-2222-4222-8222-222222222222";
const site = "https://site.example.test";
const tokenBody = {
  reviewToken: "header.payload.signature",
  expiresAt: "2026-01-01T01:00:00.000Z",
};

let fetchMock: ReturnType<typeof vi.fn>;
let opener: { closed: boolean; postMessage: ReturnType<typeof vi.fn> };
let closeSpy: ReturnType<typeof vi.spyOn>;

function setOpener(value: unknown) {
  Object.defineProperty(window, "opener", { value, configurable: true, writable: true });
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

beforeEach(() => {
  fetchMock = vi.fn(async () => json(tokenBody));
  vi.stubGlobal("fetch", fetchMock);
  opener = { closed: false, postMessage: vi.fn() };
  setOpener(opener);
  closeSpy = vi.spyOn(window, "close").mockImplementation(() => {});
  mocks.getCurrentUser.mockResolvedValue({ id: userId });
});

afterEach(() => {
  cleanup();
  setOpener(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  mocks.getCurrentUser.mockReset();
  mocks.decideWidgetAuth.mockReset();
});

async function renderPage(origin: string, decision: WidgetAuthDecision) {
  mocks.decideWidgetAuth.mockResolvedValue(decision);
  render(await WidgetAuthPage({ searchParams: Promise.resolve({ projectId, origin }) }));
}

/** Gives effects and any started fetch time to run. */
const settle = () => new Promise((r) => setTimeout(r, 20));

describe("/widget-auth page (Req 8.9)", () => {
  it("shows the origin error and sends no Review_Token for a disallowed origin", async () => {
    await renderPage("https://evil.example.test", { kind: "origin_not_allowed" });
    expect(mocks.decideWidgetAuth).toHaveBeenCalledWith(
      userId,
      projectId,
      "https://evil.example.test",
    );
    expect(screen.getByRole("alert").textContent).toBe(
      "This website origin is not allowed for the Pinpoint project.",
    );
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(opener.postMessage).not.toHaveBeenCalled();
    expect(closeSpy).not.toHaveBeenCalled();
  });

  it("posts the token to the allowed origin only", async () => {
    await renderPage(site, { kind: "ok", projectId, targetOrigin: site });
    await waitFor(() => expect(opener.postMessage).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/projects/${projectId}/review-token`,
      expect.objectContaining({ method: "POST", credentials: "same-origin" }),
    );
    expect(opener.postMessage).toHaveBeenCalledWith(
      { type: "pinpoint.token", projectId, ...tokenBody },
      site,
    );
    expect(screen.getByRole("status").textContent).toBe("Signed in. You can close this window.");
    await waitFor(() => expect(closeSpy).toHaveBeenCalled());
  });
});

describe("WidgetAuthClient", () => {
  it.each([
    ["a 403 response", () => json({ error: { code: "forbidden", message: "No" } }, 403)],
    ["a malformed token body", () => json({ reviewToken: "" })],
    ["a network error", () => Promise.reject(new TypeError("offline"))],
  ])("sends nothing after %s", async (_label, respond) => {
    fetchMock.mockImplementation(respond);
    render(<WidgetAuthClient projectId={projectId} targetOrigin={site} />);
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(
        "Sign-in could not be completed. Close this window and try again.",
      ),
    );
    expect(opener.postMessage).not.toHaveBeenCalled();
  });

  it("sends nothing when the Project is archived", async () => {
    fetchMock.mockResolvedValue(json({ error: { code: "conflict", message: "Archived" } }, 409));
    render(<WidgetAuthClient projectId={projectId} targetOrigin={site} />);
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(
        "This project is archived and no longer accepts feedback.",
      ),
    );
    expect(opener.postMessage).not.toHaveBeenCalled();
  });

  it.each([
    ["no opener", null],
    ["a closed opener", { closed: true, postMessage: vi.fn() }],
  ])("requests no token with %s", async (_label, value) => {
    setOpener(value);
    render(<WidgetAuthClient projectId={projectId} targetOrigin={site} />);
    expect(screen.getByRole("alert").textContent).toBe(
      "Open this window from the Pinpoint button on the website you are reviewing.",
    );
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
