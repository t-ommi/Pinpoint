// Minimal Host_Interface implementations for tests. They hold state in memory and never touch
// the network.
import type { ApiClient, ApiResult, AuthProvider, PanelHost, Storage } from "../../src/hosts";

/** The User ID `testApi().getMyRole()` reports. */
export const TEST_USER_ID = "00000000-0000-4000-8000-000000000001";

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
    setPriority: notFound,
    editFeedback: notFound,
    deleteFeedback: notFound,
    editReply: notFound,
    deleteReply: notFound,
    getFeedbackHistory: notFound,
    getReplyHistory: notFound,
    getMyRole: () =>
      Promise.resolve({ ok: true, data: { role: "Reviewer", userId: TEST_USER_ID } }),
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
