// AuthProvider Host_Interface. The Review_Token lives only in the Storage host under
// `pinpoint:token:<projectId>` (Req 8.6).
//
// `signIn()` opens the Pinpoint_App popup at `/widget-auth` (Req 8.8). A blocked popup gives
// `popup_blocked` (Req 8.11). The only message accepted is a `pinpoint.token` message for this
// Project that comes from the API origin and from that popup window; anything else is ignored
// and the stored token stays unchanged (Req 8.10). Closing the popup first gives `cancelled`.
import type { AuthProvider, SignInResult, Storage, Unsubscribe } from "@pinpoint/annotation";
import { parseWidgetTokenMessage, widgetAuthUrl } from "@pinpoint/shared";
import { tokenKey } from "./storage";

export const POPUP_NAME = "pinpoint-auth";
export const POPUP_FEATURES = "popup,width=480,height=640";
/** How often the Widget checks whether the user closed the popup. */
export const POPUP_POLL_MS = 500;

export interface WidgetAuth extends AuthProvider {
  /** Synchronous token read used by the ApiClient. */
  readToken(): string | null;
  isSignedIn(): boolean;
  /** Stores a Review_Token and notifies listeners. */
  setToken(token: string): void;
  /** Removes the stored Review_Token and notifies listeners (Req 8.7). */
  clear(): void;
  /** Stops a pending sign-in (resolving it as `cancelled`) and removes its listeners. */
  dispose(): void;
}

export interface WidgetAuthOptions {
  storage: Storage;
  projectId: string;
  /** Origin of the Pinpoint_App, derived from the script `src`. */
  apiOrigin: string;
  /** The host page window: opens the popup and receives its message. */
  window: Window;
}

export function createWidgetAuth(options: WidgetAuthOptions): WidgetAuth {
  const { storage, projectId, apiOrigin, window: win } = options;
  const key = tokenKey(projectId);
  const listeners = new Set<(signedIn: boolean) => void>();

  const readToken = (): string | null => {
    const value = storage.get(key);
    return value === null || value.trim() === "" ? null : value;
  };
  let signedIn = readToken() !== null;

  /** Notifies listeners when the signed-in state differs from the last one reported. */
  const sync = () => {
    const now = readToken() !== null;
    if (now === signedIn) return;
    signedIn = now;
    for (const cb of [...listeners]) cb(now);
  };

  /** The sign-in in progress: its popup, its result promise and how to end it. */
  let pending: {
    popup: Window;
    result: Promise<SignInResult>;
    finish: (r: SignInResult) => void;
  } | null = null;

  const openPopup = (): Window | null => {
    try {
      const url = widgetAuthUrl(apiOrigin, projectId, win.location.origin);
      return win.open(url, POPUP_NAME, POPUP_FEATURES) ?? null;
    } catch {
      return null;
    }
  };

  const startSignIn = (): Promise<SignInResult> => {
    if (pending !== null) {
      try {
        pending.popup.focus();
      } catch {
        // Focusing is a convenience only.
      }
      return pending.result;
    }
    const popup = openPopup();
    if (popup === null) return Promise.resolve("popup_blocked");

    let resolve!: (r: SignInResult) => void;
    const result = new Promise<SignInResult>((r) => (resolve = r));
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== apiOrigin || event.source !== popup) return;
      const parsed = parseWidgetTokenMessage(event.data);
      if (!parsed.ok || parsed.value.projectId !== projectId) return;
      auth.setToken(parsed.value.reviewToken);
      try {
        popup.close();
      } catch {
        // The popup also closes itself.
      }
      finish("ok");
    };
    const timer = win.setInterval(() => {
      if (popup.closed) finish("cancelled");
    }, POPUP_POLL_MS);
    const finish = (r: SignInResult) => {
      if (pending?.popup !== popup) return;
      pending = null;
      win.removeEventListener("message", onMessage);
      win.clearInterval(timer);
      resolve(r);
    };
    win.addEventListener("message", onMessage);
    pending = { popup, result, finish };
    return result;
  };

  const auth: WidgetAuth = {
    readToken,
    isSignedIn: () => signedIn,
    setToken(token) {
      storage.set(key, token);
      sync();
    },
    clear() {
      storage.remove(key);
      sync();
    },
    dispose() {
      pending?.finish("cancelled");
      listeners.clear();
    },
    getToken: () => Promise.resolve(readToken()),
    signIn: startSignIn,
    clearToken() {
      auth.clear();
      return Promise.resolve();
    },
    onChange(cb): Unsubscribe {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
  };
  return auth;
}
