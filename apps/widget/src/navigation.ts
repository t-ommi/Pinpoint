// SPA navigation detection (Req 7.11, 7.12). `pushState` and `replaceState` are wrapped,
// `popstate` and `hashchange` are observed, and `location.href` is polled every 500 ms for
// routers that bypass all of these. Each change of `location.href` calls `onChange` once; the
// FeedbackStore decides whether the Canonical_URL changed.

export const NAVIGATION_POLL_MS = 500;

type HistoryMethod = "pushState" | "replaceState";

/** Starts watching. The returned function stops watching and restores the history methods. */
export function watchNavigation(win: Window, onChange: (href: string) => void): () => void {
  let last = win.location.href;
  const check = () => {
    const href = win.location.href;
    if (href === last) return;
    last = href;
    onChange(href);
  };

  const history = win.history;
  const restores: Array<() => void> = [];
  for (const name of ["pushState", "replaceState"] as const satisfies readonly HistoryMethod[]) {
    const original = history[name];
    const wrapped = function (this: History, ...args: Parameters<History[typeof name]>) {
      const result = original.apply(this, args);
      check();
      return result;
    };
    history[name] = wrapped;
    restores.push(() => {
      // Only restore when nobody wrapped our wrapper afterwards.
      if (history[name] === wrapped) history[name] = original;
    });
  }

  const ac = new AbortController();
  win.addEventListener("popstate", check, { signal: ac.signal });
  win.addEventListener("hashchange", check, { signal: ac.signal });
  const timer = win.setInterval(check, NAVIGATION_POLL_MS);

  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    ac.abort();
    win.clearInterval(timer);
    for (const restore of restores) restore();
  };
}
