// Widget bootstrap (Req 2.4, 2.5, 7.11, 8.6, 8.7, 10.1 to 10.10). Reads the script tag, derives
// the API origin, guards against a second instance, wires the Host_Interfaces into the
// Annotation_Package and renders the launcher. Every failure path logs exactly one console
// message and leaves the host page untouched.
import { initAnnotation, type AnnotationHandle, type SignInResult } from "@pinpoint/annotation";
import { createApiClient } from "./api-client";
import { createWidgetAuth, type WidgetAuth } from "./auth";
import { createLauncher, type Launcher } from "./launcher";
import { watchNavigation } from "./navigation";
import { deriveApiOrigin } from "./origin";
import { createPanelHostStub } from "./panel";
import { findWidgetScript, readProjectId, scriptSrc } from "./script";
import { createBrowserStorage } from "./storage";

/** Instance guard key on `window` (Req 10.5). Shared across separately loaded bundles. */
export const INSTANCE_KEY: unique symbol = Symbol.for("pinpoint.widget");

/** Tag of the Annotation_Package's UiRoot host, used to clean up after a failed init. */
const UI_ROOT_TAG = "pinpoint-root";

export const MESSAGES = {
  apiOrigin:
    "[Pinpoint] Could not determine the API base URL: the widget script src must be an absolute http or https URL.",
  projectId:
    "[Pinpoint] Missing data-project-id attribute: add data-project-id to the widget script tag.",
  duplicate: "[Pinpoint] The widget is already running on this page; this script tag was ignored.",
  initFailed: "[Pinpoint] Widget initialization failed:",
} as const;

export const SIGN_IN_MESSAGES: Record<Exclude<SignInResult, "ok">, string> = {
  popup_blocked: "Allow pop-ups for this site to sign in to Pinpoint.",
  cancelled: "Sign-in did not complete.",
  origin_not_allowed: "This website is not allowed for the Pinpoint project.",
};

export const SIGNED_OUT_MESSAGE = "Your Pinpoint sign-in has expired. Sign in again.";

export interface BootstrapEnv {
  window: Window;
  /** `document.currentScript`, read synchronously when the script starts. */
  currentScript?: HTMLOrSVGScriptElement | null;
  /** Defaults to `window.fetch`. */
  fetch?: typeof fetch;
  /** Defaults to the global `console`. */
  console?: Pick<Console, "error" | "warn">;
  /** Defaults to the Annotation_Package's `initAnnotation`. */
  initAnnotation?: typeof initAnnotation;
}

export interface WidgetInstance {
  readonly projectId: string;
  readonly apiOrigin: string;
  readonly launcher: Launcher;
  readonly auth: WidgetAuth;
  /** The current Annotation_Package handle; a new one is created after sign-out. */
  readonly handle: AnnotationHandle;
  /** Removes every Pinpoint element and listener and releases the instance guard. Idempotent. */
  destroy(): void;
}

export function hasWidgetInstance(win: Window): boolean {
  return Object.prototype.hasOwnProperty.call(win, INSTANCE_KEY);
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function bootstrap(env: BootstrapEnv): WidgetInstance | null {
  const win = env.window;
  const doc = win.document;
  const log = env.console ?? console;

  if (hasWidgetInstance(win)) {
    log.warn(MESSAGES.duplicate);
    return null;
  }
  const script = findWidgetScript(doc, env.currentScript);
  const origin = deriveApiOrigin(script === null ? null : scriptSrc(script));
  if (!origin.ok || script === null) {
    log.error(MESSAGES.apiOrigin);
    return null;
  }
  const apiOrigin = origin.value;
  const projectId = readProjectId(script);
  if (projectId === null) {
    log.error(MESSAGES.projectId);
    return null;
  }

  const fetchImpl = env.fetch ?? win.fetch.bind(win);
  const init = env.initAnnotation ?? initAnnotation;
  const preexistingRoots = new Set(doc.querySelectorAll(UI_ROOT_TAG));

  let handle: AnnotationHandle | null = null;
  let launcher: Launcher | null = null;
  let stopNavigation: (() => void) | null = null;
  let unsubscribeAuth: (() => void) | null = null;
  let disposeAuth: (() => void) | null = null;
  let destroyed = false;

  const teardown = () => {
    if (destroyed) return;
    destroyed = true;
    const steps = [
      () => stopNavigation?.(),
      () => unsubscribeAuth?.(),
      () => disposeAuth?.(),
      () => launcher?.destroy(),
      () => handle?.destroy(),
      // Remove a UiRoot left behind by an init that threw part-way (Req 10.10).
      () => {
        for (const node of doc.querySelectorAll(UI_ROOT_TAG)) {
          if (!preexistingRoots.has(node)) node.remove();
        }
      },
      () => {
        delete (win as unknown as Record<symbol, unknown>)[INSTANCE_KEY];
      },
    ];
    for (const step of steps) {
      try {
        step();
      } catch {
        // Keep cleaning up; the failure has already been reported.
      }
    }
  };

  const fail = (e: unknown) => {
    if (destroyed) return;
    log.error(`${MESSAGES.initFailed} ${errorText(e)}`);
    teardown();
  };

  // Claimed before anything renders, so a second script that runs meanwhile stops (Req 10.5).
  Object.defineProperty(win, INSTANCE_KEY, {
    value: true,
    enumerable: false,
    configurable: true,
    writable: false,
  });

  try {
    const storage = createBrowserStorage(win);
    const auth = createWidgetAuth({ storage, projectId, apiOrigin, window: win });
    disposeAuth = () => auth.dispose();
    const api = createApiClient({
      apiOrigin,
      projectId,
      fetch: fetchImpl,
      getToken: auth.readToken,
      onUnauthorized: () => auth.clear(),
    });
    const panel = createPanelHostStub({ onReviewMode: (on) => launcher?.setReviewMode(on) });
    const startAnnotation = () => init({ projectId, auth, api, storage, panel, document: doc });

    // Host_Interfaces are wired before the launcher exists, so it is never interactive
    // without them (Req 10.4).
    handle = startAnnotation();

    const loadCurrentPage = () => {
      if (auth.isSignedIn()) handle?.setPageUrl(win.location.href);
    };

    launcher = createLauncher({
      doc,
      onSignIn: () => {
        const l = launcher;
        if (l === null) return;
        l.setBusy(true);
        l.showMessage(null);
        void auth.signIn().then(
          (result) => {
            if (destroyed) return;
            l.setBusy(false);
            if (result !== "ok") l.showMessage(SIGN_IN_MESSAGES[result]);
          },
          (e: unknown) => {
            if (destroyed) return;
            l.setBusy(false);
            l.showMessage(`${SIGN_IN_MESSAGES.cancelled} ${errorText(e)}`);
          },
        );
      },
      onToggleReview: (on) => {
        // No Review_Mode without a Review_Token (Req 10.7).
        if (handle === null || !auth.isSignedIn()) return;
        if (on) handle.enable();
        else handle.disable();
        launcher?.setReviewMode(on);
      },
    });
    launcher.setSignedIn(auth.isSignedIn());

    unsubscribeAuth = auth.onChange((signedIn) => {
      if (destroyed) return;
      try {
        if (signedIn) {
          launcher?.showMessage(null);
          launcher?.setSignedIn(true);
          loadCurrentPage();
          return;
        }
        // A 401 or sign-out: Review_Mode off, Pins gone, sign-in prompt shown (Req 8.7). A fresh
        // handle starts with no Page, so the next sign-in fetches the current Page again.
        handle?.disable();
        launcher?.setSignedIn(false);
        launcher?.showMessage(SIGNED_OUT_MESSAGE);
        handle?.destroy();
        handle = null;
        handle = startAnnotation();
      } catch (e) {
        fail(e);
      }
    });

    // SPA navigation (Req 7.11). Signed out, nothing is fetched (Req 10.7).
    stopNavigation = watchNavigation(win, (href) => {
      if (auth.isSignedIn()) handle?.setPageUrl(href);
    });
    loadCurrentPage();

    const instanceLauncher = launcher;
    return {
      projectId,
      apiOrigin,
      auth,
      launcher: instanceLauncher,
      get handle() {
        if (handle === null) throw new Error("The widget has been destroyed.");
        return handle;
      },
      destroy: teardown,
    };
  } catch (e) {
    fail(e);
    return null;
  }
}
