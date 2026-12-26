// Minimal Host_Interface implementations for tests. They hold state in memory and never touch
// the network.
import type { ApiClient, ApiResult, AuthProvider, PanelHost, Storage } from "../../src/hosts";

const notFound = <T>(): Promise<ApiResult<T>> =>
  Promise.resolve({ ok: false, kind: "not_found", message: "not found" });

export function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get: (key) => map.get(key) ?? null,
    set: (key, value) => void map.set(key, value),
    remove: (key) => void map.delete(key),
  };
}

export function testAuth(): AuthProvider {
  return {
    getToken: () => Promise.resolve("token"),
    signIn: () => Promise.resolve("ok"),
    clearToken: () => Promise.resolve(),
    onChange: () => () => {},
  };
}

export function testApi(): ApiClient {
  return {
    listPageFeedback: () => Promise.resolve({ ok: true, data: [] }),
    createFeedback: notFound,
    reattach: notFound,
    getThread: notFound,
    createReply: notFound,
    setStatus: notFound,
    getMyRole: () => Promise.resolve({ ok: true, data: "Reviewer" }),
  };
}

export function testPanel(): PanelHost {
  return {
    kind: "in-page",
    showFeedbackList: () => {},
    openThread: () => {},
    onThreadSelected: () => () => {},
    onReattachRequested: () => () => {},
    onReviewModeRequested: () => () => {},
    notifyReviewMode: () => {},
    notifyFeedbackChanged: () => {},
  };
}

export function testHosts() {
  return { auth: testAuth(), api: testApi(), storage: memoryStorage(), panel: testPanel() };
}
