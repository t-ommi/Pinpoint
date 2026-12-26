"use client";
// Polling while the tab is visible (Req 19.7). The interval runs only while
// `document.visibilityState === "visible"`: it stops when the tab is hidden and starts again when
// it becomes visible.
import { useEffect, useRef } from "react";

/** Thread polling interval (Req 19.7). */
export const THREAD_POLL_INTERVAL_MS = 30_000;

export function useVisiblePolling(
  callback: () => void,
  intervalMs: number = THREAD_POLL_INTERVAL_MS,
): void {
  const callbackRef = useRef(callback);
  useEffect(() => {
    callbackRef.current = callback;
  });

  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null;
    const stop = () => {
      if (timer === null) return;
      clearInterval(timer);
      timer = null;
    };
    const start = () => {
      if (timer !== null) return;
      timer = setInterval(() => {
        if (document.visibilityState === "visible") callbackRef.current();
        else stop();
      }, intervalMs);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") start();
      else stop();
    };
    onVisibilityChange();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [intervalMs]);
}
