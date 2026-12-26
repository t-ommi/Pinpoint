"use client";

// Client part of the sign-in popup (Req 8.8). The server has already checked that
// `targetOrigin` is allowed for the Project. This requests a Review_Token with the Session and
// posts it to the opener with `targetOrigin` as the exact target, never "*", so the browser
// delivers it only while the opener shows that origin.
import { ReviewTokenResponseSchema, WIDGET_TOKEN_MESSAGE_TYPE } from "@pinpoint/shared";
import type { WidgetTokenMessage } from "@pinpoint/shared";
import { useEffect, useRef, useState } from "react";

type State = "working" | "sent" | "no_opener" | "archived" | "failed";

const TEXT: Record<State, string> = {
  working: "Signing you in…",
  sent: "Signed in. You can close this window.",
  no_opener: "Open this window from the Pinpoint button on the website you are reviewing.",
  archived: "This project is archived and no longer accepts feedback.",
  failed: "Sign-in could not be completed. Close this window and try again.",
};

/** The popup closes itself after this delay if the Widget has not closed it already. */
const CLOSE_DELAY_MS = 500;

export function WidgetAuthClient({
  projectId,
  targetOrigin,
}: {
  projectId: string;
  targetOrigin: string;
}) {
  const [state, setState] = useState<State>("working");
  const started = useRef(false);

  useEffect(() => {
    // One token per popup, also under React Strict Mode's double effect run.
    if (started.current) return;
    started.current = true;
    const opener = window.opener as Window | null;
    if (opener === null || opener.closed) {
      setState("no_opener");
      return;
    }
    void (async () => {
      try {
        const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/review-token`, {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
        });
        if (res.status === 409) return setState("archived");
        const parsed = ReviewTokenResponseSchema.safeParse(res.ok ? await res.json() : null);
        if (!parsed.success) return setState("failed");
        const message: WidgetTokenMessage = {
          type: WIDGET_TOKEN_MESSAGE_TYPE,
          projectId,
          reviewToken: parsed.data.reviewToken,
          expiresAt: parsed.data.expiresAt,
        };
        opener.postMessage(message, targetOrigin);
        setState("sent");
        window.setTimeout(() => window.close(), CLOSE_DELAY_MS);
      } catch {
        setState("failed");
      }
    })();
  }, [projectId, targetOrigin]);

  return (
    <p
      role={state === "working" || state === "sent" ? "status" : "alert"}
      className={state === "working" || state === "sent" ? "text-sm" : "text-sm text-destructive"}
    >
      {TEXT[state]}
    </p>
  );
}
