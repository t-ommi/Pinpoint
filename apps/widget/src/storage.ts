// Storage Host_Interface backed by `sessionStorage` (Req 8.6). When `sessionStorage` is
// unavailable or throws (blocked storage, sandboxed frames, quota), values live in memory for
// the lifetime of the page. Nothing is written to `localStorage`, IndexedDB or cookies.
import type { Storage } from "@pinpoint/annotation";

/** The `sessionStorage` key of a Project's Review_Token. */
export function tokenKey(projectId: string): string {
  return `pinpoint:token:${projectId}`;
}

export function createBrowserStorage(win: Window): Storage {
  const memory = new Map<string, string>();
  let session: globalThis.Storage | null;
  try {
    session = win.sessionStorage;
  } catch {
    session = null;
  }

  return {
    get(key) {
      if (session !== null) {
        try {
          return session.getItem(key);
        } catch {
          session = null;
        }
      }
      return memory.get(key) ?? null;
    },
    set(key, value) {
      if (session !== null) {
        try {
          session.setItem(key, value);
          return;
        } catch {
          session = null;
        }
      }
      memory.set(key, value);
    },
    remove(key) {
      memory.delete(key);
      if (session === null) return;
      try {
        session.removeItem(key);
      } catch {
        session = null;
      }
    },
  };
}
