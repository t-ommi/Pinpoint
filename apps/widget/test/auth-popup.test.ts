// Basic tests for the popup sign-in (Req 8.8, 8.10, 8.11). Task 10.11 adds the full flow tests.
import { WIDGET_TOKEN_MESSAGE_TYPE } from "@pinpoint/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { POPUP_NAME, createWidgetAuth } from "../src/auth";
import { createBrowserStorage, tokenKey } from "../src/storage";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const API_ORIGIN = "https://app.example.test";

afterEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
  document.body.replaceChildren();
});

function setup() {
  const auth = createWidgetAuth({
    storage: createBrowserStorage(window),
    projectId: PROJECT_ID,
    apiOrigin: API_ORIGIN,
    window,
  });
  return auth;
}

/** A real Window object to stand in for the popup, so it can be a MessageEvent source. */
function fakePopup(): Window {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  return frame.contentWindow as Window;
}

const tokenMessage = {
  type: WIDGET_TOKEN_MESSAGE_TYPE,
  projectId: PROJECT_ID,
  reviewToken: "header.payload.signature",
  expiresAt: "2026-01-01T01:00:00.000Z",
};

describe("AuthProvider.signIn", () => {
  it("opens /widget-auth with the Project ID and the host origin", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(fakePopup());
    const auth = setup();
    void auth.signIn();
    const [url, name] = open.mock.calls[0] ?? [];
    const parsed = new URL(String(url));
    expect(parsed.origin + parsed.pathname).toBe(`${API_ORIGIN}/widget-auth`);
    expect(parsed.searchParams.get("projectId")).toBe(PROJECT_ID);
    expect(parsed.searchParams.get("origin")).toBe(location.origin);
    expect(name).toBe(POPUP_NAME);
    auth.dispose();
  });

  it("returns popup_blocked when the browser blocks the popup (Req 8.11)", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    expect(await setup().signIn()).toBe("popup_blocked");
  });

  it("stores the token from the popup and resolves ok", async () => {
    const popup = fakePopup();
    vi.spyOn(window, "open").mockReturnValue(popup);
    const auth = setup();
    const changes: boolean[] = [];
    auth.onChange((signedIn) => changes.push(signedIn));
    const result = auth.signIn();

    // Ignored: wrong origin, then the right origin from another window (Req 8.10).
    window.dispatchEvent(
      new MessageEvent("message", {
        data: tokenMessage,
        origin: "https://evil.test",
        source: popup,
      }),
    );
    window.dispatchEvent(
      new MessageEvent("message", { data: tokenMessage, origin: API_ORIGIN, source: window }),
    );
    expect(sessionStorage.getItem(tokenKey(PROJECT_ID))).toBeNull();

    window.dispatchEvent(
      new MessageEvent("message", { data: tokenMessage, origin: API_ORIGIN, source: popup }),
    );
    expect(await result).toBe("ok");
    expect(sessionStorage.getItem(tokenKey(PROJECT_ID))).toBe(tokenMessage.reviewToken);
    expect(changes).toEqual([true]);
  });
});
