// ResolveWatcher: watches the host page DOM and runs retry passes so unlocated Feedback gets its
// Pin once its element appears, and a Pin whose element was removed goes away (Req 15.9, 15.10,
// 18.4, 18.8). Mutations inside the UiRoot are ignored, so Pinpoint's own rendering never
// triggers a pass. Passes are throttled to one per interval, leading and trailing: the first
// change runs a pass at once, and changes during the interval run one more pass at its end.

/** Minimum time between two passes, in milliseconds (Req 15.9). */
export const RESOLVE_THROTTLE_MS = 250;

export interface ResolveWatcherOptions {
  doc: Document;
  /** True for nodes that belong to Pinpoint; their mutations are ignored. */
  isExcluded: (node: Node) => boolean;
  /** One retry pass. */
  pass: () => void;
  /** Defaults to RESOLVE_THROTTLE_MS. */
  intervalMs?: number;
}

export interface ResolveWatcher {
  /** Disconnects the observer and clears the pending timer. Idempotent. */
  destroy(): void;
}

function isRelevant(record: MutationRecord, isExcluded: (node: Node) => boolean): boolean {
  if (isExcluded(record.target)) return false;
  if (record.type !== "childList") return true;
  // Adding or removing the UiRoot host itself is not a page change.
  const nodes = [...Array.from(record.addedNodes), ...Array.from(record.removedNodes)];
  return nodes.length === 0 || nodes.some((n) => !isExcluded(n));
}

export function createResolveWatcher(options: ResolveWatcherOptions): ResolveWatcher {
  const { doc, isExcluded, pass } = options;
  const interval = options.intervalMs ?? RESOLVE_THROTTLE_MS;
  const view = doc.defaultView;
  // Timers of the injected document's window, so tests with fake timers or another realm work.
  const timers: Pick<Window, "setTimeout" | "clearTimeout"> =
    view ?? (globalThis as unknown as Window);
  let timer: number | null = null;
  let pending = false;
  let destroyed = false;

  function run(): void {
    pending = false;
    timer = timers.setTimeout(onTimer, interval);
    pass();
  }

  function onTimer(): void {
    timer = null;
    if (!destroyed && pending) run();
  }

  function onChange(): void {
    if (destroyed) return;
    if (timer === null) run();
    else pending = true;
  }

  const ObserverCtor = view?.MutationObserver ?? globalThis.MutationObserver;
  const observer = new ObserverCtor((records) => {
    if (records.some((r) => isRelevant(r, isExcluded))) onChange();
  });
  observer.observe(doc.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true,
  });

  return {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      observer.disconnect();
      if (timer !== null) timers.clearTimeout(timer);
      timer = null;
      pending = false;
    },
  };
}
