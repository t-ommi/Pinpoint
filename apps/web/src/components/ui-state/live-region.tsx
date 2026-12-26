"use client";
// Polite live region for outcome announcements: Feedback created, Reply posted, Status changed
// (Req 29.10). Announcing never moves focus. Each announcement replaces the text node, so the same
// message said twice is read twice.
import { createContext, useCallback, useContext, useState, type ReactNode } from "react";

type Announce = (message: string) => void;

const AnnounceContext = createContext<Announce | null>(null);

export function LiveRegionProvider({ children }: { children: ReactNode }) {
  const [entry, setEntry] = useState({ id: 0, message: "" });
  const announce = useCallback<Announce>(
    (message) => setEntry((prev) => ({ id: prev.id + 1, message })),
    [],
  );
  return (
    <AnnounceContext value={announce}>
      {children}
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        <span key={entry.id}>{entry.message}</span>
      </div>
    </AnnounceContext>
  );
}

/** Returns `announce(message)`. Must be called inside a `LiveRegionProvider`. */
export function useAnnounce(): Announce {
  const announce = useContext(AnnounceContext);
  if (announce === null) throw new Error("useAnnounce must be used inside a LiveRegionProvider.");
  return announce;
}
