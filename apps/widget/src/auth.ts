// AuthProvider Host_Interface. The Review_Token lives only in the Storage host under
// `pinpoint:token:<projectId>` (Req 8.6). The sign-in popup arrives in task 10.10; until then
// `signIn()` picks up a token that was placed in `sessionStorage` (for example by a test).
import type { AuthProvider, SignInResult, Storage, Unsubscribe } from "@pinpoint/annotation";
import { tokenKey } from "./storage";

export interface WidgetAuth extends AuthProvider {
  /** Synchronous token read used by the ApiClient. */
  readToken(): string | null;
  isSignedIn(): boolean;
  /** Stores a Review_Token and notifies listeners. */
  setToken(token: string): void;
  /** Removes the stored Review_Token and notifies listeners (Req 8.7). */
  clear(): void;
}

export interface WidgetAuthOptions {
  storage: Storage;
  projectId: string;
}

export function createWidgetAuth(options: WidgetAuthOptions): WidgetAuth {
  const { storage } = options;
  const key = tokenKey(options.projectId);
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
    getToken: () => Promise.resolve(readToken()),
    signIn(): Promise<SignInResult> {
      sync();
      return Promise.resolve(signedIn ? "ok" : "cancelled");
    },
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
