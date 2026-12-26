// FeedbackStore: the Feedback of the current Page, their Pin numbers and which of them resolve
// to an element (Req 7.11, 7.12, 14.9, 18.2). It reaches the DOM only through the injected
// `resolve` function, so it can be tested with plain objects as targets.
import {
  normalizePageUrl,
  parseAnchorValue,
  type Anchor,
  type CanonicalUrl,
  type FeedbackDTO,
} from "@pinpoint/shared";
import type { ApiClient, ApiErrorKind, Unsubscribe } from "./hosts";

/** The fields `assignPinNumbers` orders by. */
export type PinSortKey = { readonly id: string; readonly createdAt: string };

function timeOf(createdAt: string): number {
  const t = Date.parse(createdAt);
  // Unparseable timestamps sort last, so the order stays total.
  return Number.isNaN(t) ? Number.POSITIVE_INFINITY : t;
}

/** Ascending `(createdAt, id)`; ids compare by UTF-16 code units, independent of locale. */
export function comparePinOrder(a: PinSortKey, b: PinSortKey): number {
  const ta = timeOf(a.createdAt);
  const tb = timeOf(b.createdAt);
  if (ta !== tb) return ta < tb ? -1 : 1;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

/**
 * Numbers Feedback from 1 by ascending `(createdAt, id)` (Req 18.2). Pure: the result depends
 * only on the ids and timestamps, not on input order or located state.
 */
export function assignPinNumbers(feedback: readonly PinSortKey[]): Map<string, number> {
  const numbers = new Map<string, number>();
  for (const f of [...feedback].sort(comparePinOrder)) {
    if (!numbers.has(f.id)) numbers.set(f.id, numbers.size + 1);
  }
  return numbers;
}

export type FeedbackLoadState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "loaded" }
  | { kind: "error"; error: ApiErrorKind; message: string };

export interface FeedbackStoreItem<T> {
  readonly feedback: FeedbackDTO;
  /** The parsed stored Anchor, or null when it failed `parseAnchorValue` (Req 14.9). */
  readonly anchor: Anchor | null;
  readonly pinNumber: number;
  /** The resolved target, or null for Unlocated_Feedback. */
  readonly target: T | null;
}

export interface FeedbackStoreOptions<T> {
  api: Pick<ApiClient, "listPageFeedback">;
  /** Returns the single element an Anchor resolves to, or null when it is unlocated. */
  resolve: (anchor: Anchor) => T | null;
}

export interface FeedbackStore<T> {
  /** The current Canonical_URL, or null before the first valid `setPageUrl`. */
  readonly canonicalUrl: CanonicalUrl | null;
  readonly loadState: FeedbackLoadState;
  /** Feedback id to resolved target. Ids missing here are Unlocated_Feedback. */
  readonly located: ReadonlyMap<string, T>;
  /** Every Feedback of the current Page in Pin number order, located or not. */
  items(): FeedbackStoreItem<T>[];
  /**
   * Normalizes `rawUrl`. When the Canonical_URL changed, clears the previous Page's Feedback and
   * Pins and requests the new list (Req 7.11); otherwise does nothing (Req 7.12). Returns true
   * when the Page changed. Invalid URLs are ignored.
   */
  setPageUrl(rawUrl: string): boolean;
  /**
   * Adds a newly created Feedback of the current Page, resolves its Anchor and renumbers the
   * Pins (Req 16.5, 18.2). Ignores duplicates, Feedback of another Page and calls after destroy.
   * Returns true when it was added.
   */
  add(feedback: FeedbackDTO): boolean;
  /**
   * One retry pass (Req 15.9, 15.10, 18.4, 18.8): a located Feedback whose target satisfies
   * `isDetached` becomes unlocated, then every unlocated Feedback with a valid Anchor is resolved
   * again. Pin numbers and Feedback data stay unchanged. Notifies and returns true only when the
   * located set changed.
   */
  reresolve(isDetached: (target: T) => boolean): boolean;
  /**
   * Fetches the current Page's list again without clearing it (panel polling and retry,
   * Req 19.7, 29.3). From the error state it shows `loading` first; a failed reload after a
   * successful load keeps the list and the `loaded` state. Returns false while a first load is
   * pending, before any Page and after destroy.
   */
  reload(): boolean;
  /**
   * Replaces the data of a Feedback already in the store, such as after a Status change, and
   * keeps its Anchor, target and Pin number. Returns true when it was replaced.
   */
  update(feedback: FeedbackDTO): boolean;
  /**
   * Applies a confirmed reattach (Req 28.7): replaces the Feedback data and its Anchor with the
   * returned ones and resolves the new Anchor. The Pin number stays the one defined by creation
   * order. Returns true when the Feedback was in the store.
   */
  reattach(feedback: FeedbackDTO): boolean;
  /** Called after every state change (clear, load, add, error, reresolve, reload, update). */
  subscribe(cb: () => void): Unsubscribe;
  /** Drops all state and listeners; ignores responses still in flight. Idempotent. */
  destroy(): void;
}

type Entry<T> = { feedback: FeedbackDTO; anchor: Anchor | null; target: T | null };

export function createFeedbackStore<T>(options: FeedbackStoreOptions<T>): FeedbackStore<T> {
  const { api, resolve } = options;
  const listeners = new Set<() => void>();
  let canonicalUrl: CanonicalUrl | null = null;
  let loadState: FeedbackLoadState = { kind: "idle" };
  let entries: Entry<T>[] = [];
  let numbers = new Map<string, number>();
  let located = new Map<string, T>();
  // Incremented on every Page change and on destroy, so stale responses are dropped.
  let generation = 0;
  let destroyed = false;

  const notify = () => {
    for (const cb of [...listeners]) cb();
  };

  const toEntry = (feedback: FeedbackDTO): Entry<T> => {
    const parsed = parseAnchorValue(feedback.anchor);
    const anchor = parsed.ok ? parsed.value : null;
    return { feedback, anchor, target: anchor === null ? null : resolve(anchor) };
  };

  const accept = (list: readonly FeedbackDTO[]) => {
    const seen = new Set<string>();
    entries = [];
    located = new Map();
    for (const feedback of list) {
      if (seen.has(feedback.id)) continue;
      seen.add(feedback.id);
      const entry = toEntry(feedback);
      entries.push(entry);
      if (entry.target !== null) located.set(feedback.id, entry.target);
    }
    numbers = assignPinNumbers(entries.map((e) => e.feedback));
  };

  // Incremented per request, so only the latest response for a Page applies.
  let request = 0;

  const load = async (url: CanonicalUrl, gen: number, keepOnError = false) => {
    const mine = ++request;
    let result: Awaited<ReturnType<typeof api.listPageFeedback>>;
    try {
      result = await api.listPageFeedback(url);
    } catch (e) {
      result = { ok: false, kind: "network", message: e instanceof Error ? e.message : String(e) };
    }
    if (gen !== generation || mine !== request) return;
    if (result.ok) {
      accept(result.data);
      loadState = { kind: "loaded" };
    } else if (keepOnError) {
      return;
    } else {
      loadState = { kind: "error", error: result.kind, message: result.message };
    }
    notify();
  };

  return {
    get canonicalUrl() {
      return canonicalUrl;
    },
    get loadState() {
      return loadState;
    },
    get located() {
      return located;
    },
    items() {
      return entries
        .map((e) => ({ ...e, pinNumber: numbers.get(e.feedback.id) ?? 0 }))
        .sort((a, b) => a.pinNumber - b.pinNumber);
    },
    setPageUrl(rawUrl) {
      if (destroyed || typeof rawUrl !== "string") return false;
      const result = normalizePageUrl(rawUrl);
      if (!result.ok || result.value === canonicalUrl) return false;
      canonicalUrl = result.value;
      generation++;
      entries = [];
      numbers = new Map();
      located = new Map();
      loadState = { kind: "loading" };
      notify();
      void load(result.value, generation);
      return true;
    },
    add(feedback) {
      if (destroyed || canonicalUrl === null || feedback.canonicalUrl !== canonicalUrl)
        return false;
      if (entries.some((e) => e.feedback.id === feedback.id)) return false;
      const entry = toEntry(feedback);
      entries = [...entries, entry];
      if (entry.target !== null) located = new Map(located).set(feedback.id, entry.target);
      numbers = assignPinNumbers(entries.map((e) => e.feedback));
      notify();
      return true;
    },
    reresolve(isDetached) {
      if (destroyed) return false;
      let changed = false;
      const next = new Map<string, T>();
      entries = entries.map((entry) => {
        let target = entry.target;
        if (target !== null && isDetached(target)) target = null;
        if (target === null && entry.anchor !== null) target = resolve(entry.anchor);
        if (target !== null) next.set(entry.feedback.id, target);
        if (target === entry.target) return entry;
        changed = true;
        return { ...entry, target };
      });
      if (!changed) return false;
      located = next;
      notify();
      return true;
    },
    reload() {
      if (destroyed || canonicalUrl === null || loadState.kind === "loading") return false;
      const retry = loadState.kind === "error";
      if (retry) {
        loadState = { kind: "loading" };
        notify();
      }
      void load(canonicalUrl, generation, !retry);
      return true;
    },
    update(feedback) {
      if (destroyed) return false;
      const index = entries.findIndex((e) => e.feedback.id === feedback.id);
      if (index < 0) return false;
      entries = entries.map((e, i) => (i === index ? { ...e, feedback } : e));
      notify();
      return true;
    },
    reattach(feedback) {
      if (destroyed) return false;
      const index = entries.findIndex((e) => e.feedback.id === feedback.id);
      if (index < 0) return false;
      const entry = toEntry(feedback);
      entries = entries.map((e, i) => (i === index ? entry : e));
      const next = new Map(located);
      if (entry.target === null) next.delete(feedback.id);
      else next.set(feedback.id, entry.target);
      located = next;
      notify();
      return true;
    },
    subscribe(cb) {
      if (destroyed) return () => {};
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      generation++;
      listeners.clear();
      entries = [];
      numbers = new Map();
      located = new Map();
    },
  };
}
