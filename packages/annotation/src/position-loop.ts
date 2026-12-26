// PositionLoop: re-measures Pins in one animation frame after a page scroll (capture on the
// window, so nested scroll containers count), a viewport resize, or a size change of any
// observed element (Req 18.3). Listeners and the ResizeObserver exist only while at least one
// element is observed, and `destroy()` removes all of them.

export interface PositionLoop {
  /** Starts watching `target` for size changes; attaches window listeners on the first one. */
  observe(target: Element): void;
  /** Stops watching `target`; detaches everything when nothing is left. */
  unobserve(target: Element): void;
  /** Requests one `measure` call in the next animation frame. Repeated calls share a frame. */
  schedule(): void;
  /** Cancels the pending frame and removes every listener and observer. Idempotent. */
  destroy(): void;
}

export function createPositionLoop(view: Window | null, measure: () => void): PositionLoop {
  const observed = new Set<Element>();
  let listeners: AbortController | null = null;
  let resizeObserver: ResizeObserver | null = null;
  let frame: number | null = null;
  let destroyed = false;

  function run(): void {
    frame = null;
    if (!destroyed) measure();
  }

  function schedule(): void {
    if (destroyed || frame !== null) return;
    // A document without a window has no frames; measure immediately.
    if (view === null || typeof view.requestAnimationFrame !== "function") {
      measure();
      return;
    }
    frame = view.requestAnimationFrame(run);
  }

  function attach(): void {
    if (view === null || listeners !== null) return;
    const ac = new AbortController();
    const opts: AddEventListenerOptions = { capture: true, passive: true, signal: ac.signal };
    view.addEventListener("scroll", schedule, opts);
    view.addEventListener("resize", schedule, opts);
    listeners = ac;
    const RO = (view as Window & { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
    if (typeof RO === "function") resizeObserver = new RO(() => schedule());
  }

  function detach(): void {
    listeners?.abort();
    listeners = null;
    resizeObserver?.disconnect();
    resizeObserver = null;
  }

  return {
    observe(target) {
      if (destroyed || observed.has(target)) return;
      observed.add(target);
      attach();
      resizeObserver?.observe(target);
    },
    unobserve(target) {
      if (!observed.delete(target)) return;
      resizeObserver?.unobserve(target);
      if (observed.size === 0) detach();
    },
    schedule,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (frame !== null && view !== null) view.cancelAnimationFrame(frame);
      frame = null;
      observed.clear();
      detach();
    },
  };
}
