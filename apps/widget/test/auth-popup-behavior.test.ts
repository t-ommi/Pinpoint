// Sign-in popup flow in the Widget (Req 8.10, 8.11): a blocked popup keeps sign-in available in
// the launcher, and only a well-formed token message for this Project from the API origin and
// the opened popup is stored.
import { WIDGET_TOKEN_MESSAGE_TYPE } from "@pinpoint/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWidgetAuth } from "../src/auth";
import { bootstrap, SIGN_IN_MESSAGES, type WidgetInstance } from "../src/bootstrap";
import { LAUNCHER_LABELS } from "../src/launcher";
import { createBrowserStorage, tokenKey } from "../src/storage";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_PROJECT_ID = "22222222-2222-4222-8222-222222222222";
const API_ORIGIN = "https://app.example.test";
const KEY = tokenKey(PROJECT_ID);

const instances: WidgetInstance[] = [];

afterEach(() => {
  for (const i of instances.splice(0)) i.destroy();
  vi.restoreAllMocks();
  sessionStorage.clear();
  document.head.replaceChildren();
  document.body.replaceChildren();
});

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

function post(data: unknown, origin: string, source: Window | null) {
  window.dispatchEvent(new MessageEvent("message", { data, origin, source }));
}

/** Lets pending promise callbacks run. */
const flush = () => new Promise((r) => setTimeout(r, 0));

function startWidget() {
  const script = document.createElement("script");
  script.setAttribute("src", `${API_ORIGIN}/widget.js`);
  script.setAttribute("data-project-id", PROJECT_ID);
  document.head.append(script);
  const fetchImpl = (async () =>
    new Response(JSON.stringify({ items: [] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })) as unknown as typeof fetch;
  const instance = bootstrap({ window, currentScript: script, fetch: fetchImpl });
  if (instance === null) throw new Error("bootstrap failed");
  instances.push(instance);
  return instance;
}

describe("blocked popup (Req 8.11)", () => {
  it("shows the pop-up message and keeps sign-in available for a retry", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const { launcher } = startWidget();

    launcher.button.click();
    await flush();
    expect(open).toHaveBeenCalledTimes(1);
    expect(launcher.message).toBe(SIGN_IN_MESSAGES.popup_blocked);
    expect(launcher.message).toBe("Allow pop-ups for this site to sign in to Pinpoint.");
    expect(launcher.state).toBe("signed-out");
    expect(launcher.button.disabled).toBe(false);
    expect(launcher.button.textContent).toBe(LAUNCHER_LABELS["signed-out"]);

    // Still blocked: the second click tries again and keeps the message.
    launcher.button.click();
    await flush();
    expect(open).toHaveBeenCalledTimes(2);
    expect(launcher.message).toBe(SIGN_IN_MESSAGES.popup_blocked);
    expect(launcher.button.disabled).toBe(false);

    // Pop-ups allowed now: the retry signs in and clears the message.
    const popup = fakePopup();
    open.mockReturnValue(popup);
    launcher.button.click();
    expect(open).toHaveBeenCalledTimes(3);
    expect(launcher.message).toBe("");
    expect(launcher.button.disabled).toBe(true);
    post(tokenMessage, API_ORIGIN, popup);
    await flush();
    expect(launcher.state).toBe("ready");
    expect(launcher.button.disabled).toBe(false);
    expect(sessionStorage.getItem(KEY)).toBe(tokenMessage.reviewToken);
  });

  it("treats a throwing window.open as blocked", async () => {
    vi.spyOn(window, "open").mockImplementation(() => {
      throw new Error("blocked");
    });
    const { launcher } = startWidget();
    launcher.button.click();
    await flush();
    expect(launcher.message).toBe(SIGN_IN_MESSAGES.popup_blocked);
    expect(launcher.button.disabled).toBe(false);
  });
});

describe("token message filter (Req 8.10)", () => {
  function setup() {
    const popup = fakePopup();
    vi.spyOn(window, "open").mockReturnValue(popup);
    const auth = createWidgetAuth({
      storage: createBrowserStorage(window),
      projectId: PROJECT_ID,
      apiOrigin: API_ORIGIN,
      window,
    });
    let settled = false;
    const result = auth.signIn();
    void result.then(() => (settled = true));
    return { auth, popup, result, isSettled: () => settled };
  }

  const { type: _t, ...withoutType } = tokenMessage;
  const { reviewToken: _r, ...withoutToken } = tokenMessage;
  const ignoredData: Array<[string, unknown]> = [
    ["another Project ID", { ...tokenMessage, projectId: OTHER_PROJECT_ID }],
    ["a non-UUID Project ID", { ...tokenMessage, projectId: "not-a-uuid" }],
    ["a JSON string", JSON.stringify(tokenMessage)],
    ["null", null],
    ["no type", withoutType],
    ["another type", { ...tokenMessage, type: "pinpoint.other" }],
    ["no token", withoutToken],
    ["an empty token", { ...tokenMessage, reviewToken: "" }],
    ["a non-string token", { ...tokenMessage, reviewToken: 42 }],
    ["an invalid expiry", { ...tokenMessage, expiresAt: "tomorrow" }],
    ["an extra field", { ...tokenMessage, extra: true }],
  ];

  it.each(ignoredData)("ignores a message with %s", async (_label, data) => {
    sessionStorage.setItem(KEY, "old-token");
    const { auth, popup, isSettled } = setup();
    post(data, API_ORIGIN, popup);
    await flush();
    expect(sessionStorage.getItem(KEY)).toBe("old-token");
    expect(isSettled()).toBe(false);
    auth.dispose();
  });

  it.each([
    ["another origin", "https://evil.example.test"],
    ["http instead of https", "http://app.example.test"],
    ["a look-alike host", `${API_ORIGIN}.evil.test`],
    ["another port", "https://app.example.test:8443"],
    ["an empty origin", ""],
  ])("ignores a valid token message from %s", async (_label, origin) => {
    sessionStorage.setItem(KEY, "old-token");
    const { auth, popup, isSettled } = setup();
    post(tokenMessage, origin, popup);
    await flush();
    expect(sessionStorage.getItem(KEY)).toBe("old-token");
    expect(isSettled()).toBe(false);
    auth.dispose();
  });

  it("ignores a valid token message from the API origin but another window", async () => {
    const { auth, isSettled } = setup();
    const changes: boolean[] = [];
    auth.onChange((signedIn) => changes.push(signedIn));
    post(tokenMessage, API_ORIGIN, window);
    post(tokenMessage, API_ORIGIN, fakePopup());
    post(tokenMessage, API_ORIGIN, null);
    await flush();
    expect(sessionStorage.getItem(KEY)).toBeNull();
    expect(auth.isSignedIn()).toBe(false);
    expect(changes).toEqual([]);
    expect(isSettled()).toBe(false);
    auth.dispose();
  });

  it("stores a valid message only in sessionStorage under pinpoint:token:<projectId>", async () => {
    // Under Node 22+ the global Web Storage may be Node's own, so spy on whatever prototype
    // `sessionStorage` really has; `localStorage` shares it.
    const proto = Object.getPrototypeOf(window.sessionStorage) as globalThis.Storage;
    const setItem = vi.spyOn(proto, "setItem");
    const { auth, popup, result } = setup();
    post({ ...tokenMessage, projectId: OTHER_PROJECT_ID }, API_ORIGIN, popup);
    post(tokenMessage, API_ORIGIN, popup);
    expect(await result).toBe("ok");
    expect(KEY).toBe(`pinpoint:token:${PROJECT_ID}`);
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(setItem.mock.contexts[0]).toBe(window.sessionStorage);
    expect(setItem.mock.calls[0]).toEqual([KEY, tokenMessage.reviewToken]);
    expect(sessionStorage).toHaveLength(1);
    expect(sessionStorage.getItem(KEY)).toBe(tokenMessage.reviewToken);
    expect(document.cookie).toBe("");
    expect(auth.readToken()).toBe(tokenMessage.reviewToken);

    // The listener is gone once sign-in finished: a later message changes nothing.
    post({ ...tokenMessage, reviewToken: "later" }, API_ORIGIN, popup);
    await flush();
    expect(sessionStorage.getItem(KEY)).toBe(tokenMessage.reviewToken);
  });
});
