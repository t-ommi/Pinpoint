// Behavior of the Widget bootstrap (Req 2.5, 8.6, 8.7, 10.2, 10.4, 10.5, 10.7, 10.8, 10.10).
import {
  initAnnotation,
  type AnnotationHandle,
  type AnnotationOptions,
} from "@pinpoint/annotation";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  bootstrap,
  hasWidgetInstance,
  MESSAGES,
  SIGNED_OUT_MESSAGE,
  type BootstrapEnv,
  type WidgetInstance,
} from "../src/bootstrap";
import { LAUNCHER_LABELS } from "../src/launcher";
import { createBrowserStorage, tokenKey } from "../src/storage";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_PROJECT_ID = "22222222-2222-4222-8222-222222222222";
const SRC = "https://app.example.test/widget.js";

const instances: WidgetInstance[] = [];

afterEach(() => {
  for (const i of instances.splice(0)) i.destroy();
  sessionStorage.clear();
  document.head.replaceChildren();
  document.body.replaceChildren();
  history.replaceState(null, "", "/");
});

function addScript(attrs: { src?: string | null; projectId?: string | null } = {}) {
  const script = document.createElement("script");
  const src = attrs.src === undefined ? SRC : attrs.src;
  if (src !== null) script.setAttribute("src", src);
  const projectId = attrs.projectId === undefined ? PROJECT_ID : attrs.projectId;
  if (projectId !== null) script.setAttribute("data-project-id", projectId);
  document.head.append(script);
  return script;
}

function recordingConsole() {
  const errors: string[] = [];
  const warnings: string[] = [];
  return {
    errors,
    warnings,
    console: {
      error: (...args: unknown[]) => void errors.push(args.map(String).join(" ")),
      warn: (...args: unknown[]) => void warnings.push(args.map(String).join(" ")),
    },
  };
}

type Responder = (url: string) => Response;

function recordingFetch(respond: Responder = () => json({ items: [] })) {
  const calls: string[] = [];
  let responder = respond;
  const fetchImpl = (async (url: string) => {
    calls.push(url);
    return responder(url);
  }) as unknown as typeof fetch;
  return { calls, fetch: fetchImpl, respondWith: (r: Responder) => void (responder = r) };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

/** Wraps the real initAnnotation and records calls on each handle it returns. */
function trackedInit(onCall?: (options: AnnotationOptions) => void) {
  const handles: Array<{ enable: number; disable: number; destroyed: boolean }> = [];
  const options: AnnotationOptions[] = [];
  const init: typeof initAnnotation = (opts) => {
    onCall?.(opts);
    options.push(opts);
    const real: AnnotationHandle = initAnnotation(opts);
    const record = { enable: 0, disable: 0, destroyed: false };
    handles.push(record);
    return {
      enable: () => {
        record.enable++;
        real.enable();
      },
      disable: () => {
        record.disable++;
        real.disable();
      },
      destroy: () => {
        record.destroyed = true;
        real.destroy();
      },
      setPageUrl: (url) => real.setPageUrl(url),
    };
  };
  return { init, handles, options };
}

function start(env: Partial<BootstrapEnv> & { currentScript: HTMLScriptElement }) {
  const instance = bootstrap({ window, ...env });
  if (instance !== null) instances.push(instance);
  return instance;
}

function expectNoWidget() {
  expect(document.querySelector("pinpoint-launcher")).toBeNull();
  expect(document.querySelector("pinpoint-root")).toBeNull();
  expect(hasWidgetInstance(window)).toBe(false);
}

describe("project ID attribute (Req 10.2)", () => {
  it.each([
    ["missing", null],
    ["empty", ""],
    ["whitespace only", " \t\n "],
  ])("%s: one error naming the attribute, no UI, no request", (_label, projectId) => {
    const log = recordingConsole();
    const net = recordingFetch();
    const instance = start({
      currentScript: addScript({ projectId }),
      fetch: net.fetch,
      console: log.console,
    });
    expect(instance).toBeNull();
    expect(log.errors).toEqual([MESSAGES.projectId]);
    expect(log.errors[0]).toContain("data-project-id");
    expect(log.warnings).toHaveLength(0);
    expect(net.calls).toHaveLength(0);
    expectNoWidget();
  });
});

describe("script src (Req 2.5)", () => {
  it.each([
    ["no src attribute", null],
    ["ftp URL", "ftp://app.example.test/widget.js"],
    ["data URL", "data:text/javascript,void 0"],
    ["javascript URL", "javascript:void 0"],
  ])("%s: one API base URL error, no UI, no request", (_label, src) => {
    const log = recordingConsole();
    const net = recordingFetch();
    const instance = start({
      currentScript: addScript({ src }),
      fetch: net.fetch,
      console: log.console,
    });
    expect(instance).toBeNull();
    expect(log.errors).toEqual([MESSAGES.apiOrigin]);
    expect(log.errors[0]).toContain("API base URL");
    expect(net.calls).toHaveLength(0);
    expectNoWidget();
  });

  it("sends requests to the origin of the script src", () => {
    sessionStorage.setItem(tokenKey(PROJECT_ID), "tok");
    const net = recordingFetch();
    start({
      currentScript: addScript({ src: "http://localhost:4000/static/widget.js?v=1" }),
      fetch: net.fetch,
    });
    expect(net.calls).toHaveLength(1);
    expect(net.calls[0]?.startsWith(`http://localhost:4000/api/projects/${PROJECT_ID}/`)).toBe(
      true,
    );
  });
});

describe("second script tag (Req 10.5)", () => {
  it("keeps the first instance, renders nothing more and warns once", () => {
    const log = recordingConsole();
    const first = start({ currentScript: addScript(), console: log.console });
    expect(first).not.toBeNull();
    const launcherHost = document.querySelector("pinpoint-launcher");
    const uiRoot = document.querySelector("pinpoint-root");

    const net = recordingFetch();
    const second = start({
      currentScript: addScript({ projectId: OTHER_PROJECT_ID }),
      fetch: net.fetch,
      console: log.console,
    });
    expect(second).toBeNull();
    expect(log.warnings).toEqual([MESSAGES.duplicate]);
    expect(log.errors).toHaveLength(0);
    expect(net.calls).toHaveLength(0);
    expect(document.querySelectorAll("pinpoint-launcher")).toHaveLength(1);
    expect(document.querySelectorAll("pinpoint-root")).toHaveLength(1);
    expect(document.querySelector("pinpoint-launcher")).toBe(launcherHost);
    expect(document.querySelector("pinpoint-root")).toBe(uiRoot);
    expect(first?.projectId).toBe(PROJECT_ID);
    expect(first?.launcher.state).toBe("signed-out");
  });
});

describe("initialization failure (Req 10.10)", () => {
  it.each([
    ["before rendering", false],
    ["after the UiRoot rendered", true],
  ])("throwing %s logs one error and removes every Pinpoint element", (_label, render) => {
    const hostButton = document.createElement("button");
    hostButton.textContent = "Host";
    let hostClicks = 0;
    hostButton.addEventListener("click", () => hostClicks++);
    document.body.append(hostButton);
    const script = addScript();
    const before = document.documentElement.outerHTML;

    const log = recordingConsole();
    const net = recordingFetch();
    const instance = start({
      currentScript: script,
      fetch: net.fetch,
      console: log.console,
      initAnnotation: (opts) => {
        if (render) initAnnotation(opts);
        throw new Error("boom");
      },
    });

    expect(instance).toBeNull();
    expect(log.errors).toEqual([`${MESSAGES.initFailed} boom`]);
    expect(net.calls).toHaveLength(0);
    expectNoWidget();
    expect(document.documentElement.outerHTML).toBe(before);
    hostButton.click();
    expect(hostClicks).toBe(1);
  });

  it("keeps a UiRoot that existed before the widget started", () => {
    const foreign = document.createElement("pinpoint-root");
    document.body.append(foreign);
    const log = recordingConsole();
    start({
      currentScript: addScript(),
      console: log.console,
      initAnnotation: () => {
        throw new Error("boom");
      },
    });
    expect(log.errors).toHaveLength(1);
    expect(foreign.isConnected).toBe(true);
  });
});

describe("Host_Interfaces (Req 10.4)", () => {
  it("are supplied to the Annotation_Package before the launcher exists", () => {
    let launcherAtInit: Element | null | undefined;
    const tracked = trackedInit(() => {
      launcherAtInit = document.querySelector("pinpoint-launcher");
    });
    const instance = start({ currentScript: addScript(), initAnnotation: tracked.init });
    expect(instance).not.toBeNull();
    expect(launcherAtInit).toBeNull();
    const [opts] = tracked.options;
    expect(opts?.projectId).toBe(PROJECT_ID);
    expect(opts?.auth).toBe(instance?.auth);
    for (const key of ["auth", "api", "storage", "panel"] as const) {
      expect(typeof opts?.[key]).toBe("object");
    }
    expect(opts?.panel.kind).toBe("in-page");
    expect(document.querySelectorAll("pinpoint-launcher")).toHaveLength(1);
  });
});

describe("launcher sign-in state (Req 10.7, 10.8)", () => {
  it("signed out: shows sign-in, keeps Review_Mode off and sends no request", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    onTestFinished(() => open.mockRestore());
    const net = recordingFetch();
    const tracked = trackedInit();
    const instance = start({
      currentScript: addScript(),
      fetch: net.fetch,
      initAnnotation: tracked.init,
    });
    expect(instance?.launcher.state).toBe("signed-out");
    expect(instance?.launcher.button.textContent).toBe(LAUNCHER_LABELS["signed-out"]);
    expect(instance?.launcher.button.hasAttribute("aria-pressed")).toBe(false);

    instance?.launcher.button.click();
    await Promise.resolve();
    history.pushState(null, "", "/other");
    instance?.handle.setPageUrl(`${location.origin}/third`);
    await new Promise((r) => setTimeout(r, 0));

    expect(instance?.launcher.state).toBe("signed-out");
    expect(tracked.handles[0]?.enable).toBe(0);
    expect(net.calls).toHaveLength(0);
  });

  it("signed in: shows the action that enables Review_Mode", () => {
    sessionStorage.setItem(tokenKey(PROJECT_ID), "tok");
    const tracked = trackedInit();
    const instance = start({
      currentScript: addScript(),
      fetch: recordingFetch().fetch,
      initAnnotation: tracked.init,
    });
    expect(instance?.launcher.state).toBe("ready");
    expect(instance?.launcher.button.textContent).toBe(LAUNCHER_LABELS.ready);
    expect(instance?.launcher.button.getAttribute("aria-pressed")).toBe("false");
    instance?.launcher.button.click();
    expect(tracked.handles[0]?.enable).toBe(1);
    expect(instance?.launcher.button.textContent).toBe(LAUNCHER_LABELS.reviewing);
    expect(instance?.launcher.button.getAttribute("aria-pressed")).toBe("true");
  });

  it("switches to the Review_Mode action when a token arrives", () => {
    const instance = start({ currentScript: addScript(), fetch: recordingFetch().fetch });
    expect(instance?.launcher.state).toBe("signed-out");
    instance?.auth.setToken("tok");
    expect(instance?.launcher.state).toBe("ready");
  });
});

describe("Review_Token storage (Req 8.6)", () => {
  it("writes the token only to sessionStorage under a key with the Project ID", () => {
    // Under Node 22+ the global Web Storage may be Node's own, so spy on whatever prototype
    // `sessionStorage` really has; `localStorage` shares it.
    const proto = Object.getPrototypeOf(window.sessionStorage) as globalThis.Storage;
    const setItem = vi.spyOn(proto, "setItem");
    const cookie = vi.spyOn(document, "cookie", "set");
    try {
      const instance = start({ currentScript: addScript(), fetch: recordingFetch().fetch });
      instance?.auth.setToken("secret-token");
      expect(tokenKey(PROJECT_ID)).toContain(PROJECT_ID);
      expect(window.sessionStorage.getItem(tokenKey(PROJECT_ID))).toBe("secret-token");
      expect(setItem).toHaveBeenCalledTimes(1);
      expect(setItem.mock.contexts[0]).toBe(window.sessionStorage);
      expect(setItem.mock.calls[0]).toEqual([tokenKey(PROJECT_ID), "secret-token"]);
      expect(cookie).not.toHaveBeenCalled();
      expect(document.cookie).toBe("");
    } finally {
      setItem.mockRestore();
      cookie.mockRestore();
    }
  });

  it("falls back to memory when sessionStorage is unavailable", () => {
    const blocked = {
      get sessionStorage(): never {
        throw new DOMException("blocked", "SecurityError");
      },
    } as unknown as Window;
    const storage = createBrowserStorage(blocked);
    storage.set("k", "v");
    expect(storage.get("k")).toBe("v");
    storage.remove("k");
    expect(storage.get("k")).toBeNull();
    expect(window.sessionStorage).toHaveLength(0);
  });
});

describe("HTTP 401 (Req 8.7)", () => {
  it("removes the token, turns Review_Mode off and shows the sign-in prompt", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    onTestFinished(() => open.mockRestore());
    sessionStorage.setItem(tokenKey(PROJECT_ID), "tok");
    const net = recordingFetch();
    const tracked = trackedInit();
    const instance = start({
      currentScript: addScript(),
      fetch: net.fetch,
      initAnnotation: tracked.init,
    });
    instance?.launcher.button.click();
    expect(instance?.launcher.state).toBe("reviewing");

    net.respondWith(() => json({ error: { code: "unauthorized", message: "Expired" } }, 401));
    instance?.handle.setPageUrl(`${location.origin}/expired`);
    await vi.waitFor(() => expect(instance?.launcher.state).toBe("signed-out"));

    expect(sessionStorage.getItem(tokenKey(PROJECT_ID))).toBeNull();
    expect(tracked.handles[0]?.disable).toBeGreaterThanOrEqual(1);
    expect(tracked.handles[0]?.destroyed).toBe(true);
    expect(instance?.launcher.message).toBe(SIGNED_OUT_MESSAGE);
    expect(instance?.launcher.button.textContent).toBe(LAUNCHER_LABELS["signed-out"]);

    // Signed out again: no more requests, and the launcher cannot start Review_Mode.
    const sent = net.calls.length;
    instance?.launcher.button.click();
    history.pushState(null, "", "/after");
    await new Promise((r) => setTimeout(r, 0));
    expect(net.calls).toHaveLength(sent);
    expect(tracked.handles.at(-1)?.enable).toBe(0);
    expect(document.querySelectorAll("pinpoint-root")).toHaveLength(1);
  });
});
