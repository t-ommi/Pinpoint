// FeedbackStore: the Feedback of the current Page, their Pin numbers and which of them resolve
// to an element (Req 7.11, 7.12, 14.9, 18.2). It reaches the DOM only through the injected
// `resolve` function, so it can be tested with plain objects as targets.
//
// With the `markup` option (annotation-tools), each entry also carries its parsed Markup and one
// item per Group_Item, each resolved on its own with its Content_Anchors (Req 16.10, 16.11, 19.4).
// Without it the store reads only `anchor`, as the mvp store did, so every Feedback is element
// Feedback at its Anchor (Req 11.3).
import {
  normalizePageUrl,
  parseAnchorValue,
  parseAreaValue,
  parseGroupValue,
  type Anchor,
  type AreaV1,
  type CanonicalUrl,
  type FeedbackDTO,
  type GroupItemV1,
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

/** The stored Markup of a Feedback after parsing; parts that failed their parser are dropped. */
export interface FeedbackMarkup {
  /** The Primary_Item's Area, or null for element Feedback and for an Area that failed (Req 8.2). */
  readonly area: AreaV1 | null;
  /**
   * Group_Items 2..n whose Anchor parsed, in stored order. Empty without a Group, for a Group whose
   * structure failed, and without the `markup` option. An item whose Area failed has `area: null`.
   */
  readonly group: readonly GroupItemV1[];
}

/** One Group_Item of a Feedback in the store. Index 0 is the Primary_Item. */
export interface FeedbackStoreGroupItem<T> {
  /** Position in the Feedback: 0 for the Primary_Item, then the stored Group order. */
  readonly index: number;
  /** The parsed Anchor, or null when it failed `parseAnchorValue`; such an item never resolves. */
  readonly anchor: Anchor | null;
  /** The parsed Area, or null for an element item and for an Area that failed its parser. */
  readonly area: AreaV1 | null;
  /** The resolved Reference element, or null when this item is unlocated (Req 16.10). */
  readonly target: T | null;
  /**
   * One entry per Content_Anchor of `area`, in stored order: its resolved element or null. All
   * null while `target` is null (Req 19.4, 19.5).
   */
  readonly contentTargets: readonly (T | null)[];
}

export interface FeedbackStoreOptions<T> {
  api: Pick<ApiClient, "listPageFeedback">;
  /** Returns the single element an Anchor resolves to, or null when it is unlocated. */
  resolve: (anchor: Anchor) => T | null;
  /**
   * Reads `area` and `group` (annotation-tools Req 8.2, 16.10, 16.11). Off by default, which keeps
   * the mvp behavior: one item per Feedback at its `anchor`, with no Area.
   */
  markup?: boolean;
  /**
   * The Reference element fallback (annotation-tools Req 19.4): called for an Area item whose
   * Reference_Anchor does not resolve while some of its Content_Anchors do, with those resolved
   * targets. Returns the Reference element they corroborate, or null. Without it, such an item
   * stays unlocated. Used only with `markup`.
   */
  resolveReference?: (anchor: Anchor, contents: readonly T[]) => T | null;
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
   *
   * With the `markup` option the pass covers every Group_Item and Content_Anchor target the same
   * way (annotation-tools Req 16.10, 19.4), and it also notifies and returns true when only one of
   * those changed.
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
  /**
   * Replaces the Feedback data and all of its Markup (`anchor`, `area`, `group`) with the given
   * DTO after a Markup_Edit or a conflict resolution, and resolves every item again. The Pin
   * number stays the one defined by creation order. Returns true when the Feedback was in the
   * store.
   */
  applyMarkup(feedback: FeedbackDTO): boolean;
  /**
   * The per-item state of a Feedback for Pins, highlights and the panel: the Primary_Item first,
   * then each stored Group_Item, resolvable or not. Returns null for an id not in the store.
   */
  itemsFor(id: string): readonly FeedbackStoreGroupItem<T>[] | null;
  /** The parsed stored Markup of a Feedback, or null for an id not in the store. */
  markupFor(id: string): FeedbackMarkup | null;
  /** Called after every state change (clear, load, add, error, reresolve, reload, update). */
  subscribe(cb: () => void): Unsubscribe;
  /** Drops all state and listeners; ignores responses still in flight. Idempotent. */
  destroy(): void;
}

type ItemState<T> = {
  anchor: Anchor | null;
  area: AreaV1 | null;
  target: T | null;
  contentTargets: (T | null)[];
};

type Entry<T> = {
  feedback: FeedbackDTO;
  /** The Primary_Item's parsed Anchor (`items[0].anchor`). */
  anchor: Anchor | null;
  /** The first resolved item's target, or null when no item resolves (Req 16.11). */
  target: T | null;
  markup: FeedbackMarkup;
  /** Index 0 is the Primary_Item; never empty. */
  items: ItemState<T>[];
};

type ParsedItem = { anchor: Anchor | null; area: AreaV1 | null };

const NO_MARKUP: FeedbackMarkup = { area: null, group: [] };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** An Area that fails the Area_Parser is dropped (Req 8.2); `null` and absent mean no Area. */
function parseStoredArea(value: unknown): AreaV1 | null {
  if (value === null || value === undefined) return null;
  const parsed = parseAreaValue(value);
  return parsed.ok ? parsed.value : null;
}

/**
 * Reads one stored Group_Item on its own: a failing Anchor makes it an unresolved item and a
 * failing Area makes it an element item, so one corrupted item does not drop the others.
 */
function parseStoredItem(value: unknown): ParsedItem {
  if (!isPlainObject(value)) return { anchor: null, area: null };
  const anchor = parseAnchorValue(value.anchor);
  return { anchor: anchor.ok ? anchor.value : null, area: parseStoredArea(value.area) };
}

/**
 * The stored Group_Items 2..n. A valid Group passes `parseGroupValue`. Otherwise, a Group whose
 * own structure (`version: 1`, a non-empty `items` array, no other keys) holds is read item by
 * item; any other value is dropped as a whole, so the Feedback renders from its Primary_Item.
 */
function parseStoredGroup(value: unknown): ParsedItem[] {
  if (value === null || value === undefined) return [];
  const parsed = parseGroupValue(value);
  if (parsed.ok) return parsed.value.items.map((item) => ({ ...item }));
  if (!isPlainObject(value) || value.version !== 1) return [];
  if (Object.keys(value).some((key) => key !== "version" && key !== "items")) return [];
  const items = value.items;
  if (!Array.isArray(items) || items.length === 0) return [];
  return items.map(parseStoredItem);
}

export function createFeedbackStore<T>(options: FeedbackStoreOptions<T>): FeedbackStore<T> {
  const { api, resolve } = options;
  const readMarkup = options.markup === true;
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

  /**
   * Content_Anchors resolve only while their item's Reference element does (Req 19.4, 19.5);
   * `fallbackItem` is the one way an unresolved Reference element is found through them.
   */
  const resolveContent = (area: AreaV1 | null, target: T | null): (T | null)[] =>
    (area?.contentAnchors ?? []).map((c) => (target === null ? null : resolve(c.anchor)));

  /**
   * For an item whose Reference_Anchor did not resolve: resolves its Content_Anchors and asks
   * `resolveReference` for the Reference element they corroborate (Req 19.4). Null when the
   * option is absent, the item has no Content_Anchors, none resolves or the fallback refuses.
   */
  const fallbackItem = (
    anchor: Anchor | null,
    area: AreaV1 | null,
  ): { target: T; contentTargets: (T | null)[] } | null => {
    const contents = area?.contentAnchors ?? [];
    if (options.resolveReference === undefined || anchor === null || contents.length === 0) {
      return null;
    }
    const contentTargets = contents.map((c) => resolve(c.anchor));
    const found = contentTargets.filter((t): t is T => t !== null);
    if (found.length === 0) return null;
    const target = options.resolveReference(anchor, found);
    return target === null ? null : { target, contentTargets };
  };

  const resolveItem = ({ anchor, area }: ParsedItem): ItemState<T> => {
    const target = anchor === null ? null : resolve(anchor);
    if (target === null) {
      const fallback = fallbackItem(anchor, area);
      if (fallback !== null) return { anchor, area, ...fallback };
    }
    return { anchor, area, target, contentTargets: resolveContent(area, target) };
  };

  const firstTarget = (items: readonly ItemState<T>[]): T | null =>
    items.find((item) => item.target !== null)?.target ?? null;

  const toEntry = (feedback: FeedbackDTO): Entry<T> => {
    const parsed = parseAnchorValue(feedback.anchor);
    const anchor = parsed.ok ? parsed.value : null;
    if (!readMarkup) {
      const target = anchor === null ? null : resolve(anchor);
      return {
        feedback,
        anchor,
        target,
        markup: NO_MARKUP,
        items: [{ anchor, area: null, target, contentTargets: [] }],
      };
    }
    // Each part is parsed on its own, so an invalid part drops only itself (Req 8.2).
    const area = parseStoredArea(feedback.area);
    const group = parseStoredGroup(feedback.group);
    const items = [{ anchor, area }, ...group].map(resolveItem);
    const markup: FeedbackMarkup = {
      area,
      group: group.flatMap(({ anchor: a, area: itemArea }) =>
        a === null ? [] : [{ anchor: a, area: itemArea }],
      ),
    };
    return { feedback, anchor, target: firstTarget(items), markup, items };
  };

  /** Retries one item's targets: detached ones are dropped, then missing ones resolved again. */
  const retryItem = (item: ItemState<T>, isDetached: (target: T) => boolean): ItemState<T> => {
    let target = item.target;
    if (target !== null && isDetached(target)) target = null;
    if (target === null && item.anchor !== null) target = resolve(item.anchor);
    if (target === null) {
      const fallback = fallbackItem(item.anchor, item.area);
      if (fallback !== null) return { ...item, ...fallback };
    }
    const contents = item.area?.contentAnchors ?? [];
    const contentTargets = contents.map((content, i) => {
      if (target === null) return null;
      let t = item.contentTargets[i] ?? null;
      if (t !== null && isDetached(t)) t = null;
      return t === null ? resolve(content.anchor) : t;
    });
    const same =
      target === item.target && contentTargets.every((t, i) => t === item.contentTargets[i]);
    return same ? item : { ...item, target, contentTargets };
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

  /** Replaces a stored Feedback with a fresh entry for `feedback`; the Pin number is kept. */
  const replace = (feedback: FeedbackDTO): boolean => {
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
        .map(({ feedback, anchor, target }) => ({
          feedback,
          anchor,
          pinNumber: numbers.get(feedback.id) ?? 0,
          target,
        }))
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
        // Every item is retried on its own (Req 16.10); `located` follows the first resolved one.
        const items = entry.items.map((item) => retryItem(item, isDetached));
        const target = firstTarget(items);
        if (target !== null) next.set(entry.feedback.id, target);
        if (items.every((item, i) => item === entry.items[i])) return entry;
        changed = true;
        return { ...entry, items, target };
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
      return replace(feedback);
    },
    applyMarkup(feedback) {
      return replace(feedback);
    },
    itemsFor(id) {
      const entry = entries.find((e) => e.feedback.id === id);
      if (entry === undefined) return null;
      return entry.items.map((item, index) => ({ index, ...item }));
    },
    markupFor(id) {
      return entries.find((e) => e.feedback.id === id)?.markup ?? null;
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
