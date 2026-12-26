"use client";
// Archive control (Req 5.6). Asks for confirmation inline before sending
// `POST /api/projects/:projectId/archive`. Archiving keeps all Project data.
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { fetchJson, toRequestError, useAnnounce } from "@/components/ui-state";

export function ArchiveSection({
  projectId,
  initialArchivedAt,
}: {
  projectId: string;
  initialArchivedAt: string | null;
}) {
  const router = useRouter();
  const announce = useAnnounce();
  const [archivedAt, setArchivedAt] = useState(initialArchivedAt);
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const openerRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  // Set by the user's own open and cancel actions, so the first render moves no focus.
  const focusTarget = useRef<"confirm" | "opener" | null>(null);

  // The control that had focus is replaced, so focus moves to the confirmation and, on
  // Cancel, back to the Archive button (Req 29.9).
  useEffect(() => {
    const target = focusTarget.current;
    focusTarget.current = null;
    if (target === "confirm") confirmRef.current?.focus();
    else if (target === "opener") openerRef.current?.focus();
  }, [confirming]);

  async function archive() {
    setPending(true);
    setError(null);
    try {
      const project = (await fetchJson(`/api/projects/${encodeURIComponent(projectId)}/archive`, {
        method: "POST",
      })) as { archivedAt: string | null };
      setArchivedAt(project.archivedAt);
      setConfirming(false);
      announce("Project archived.");
      router.refresh();
    } catch (err) {
      setError(toRequestError(err).message);
    }
    setPending(false);
  }

  return (
    <section aria-labelledby="archive-heading" className="flex flex-col gap-3">
      <h2 id="archive-heading" className="text-lg font-semibold">
        Archive project
      </h2>
      {archivedAt !== null ? (
        <p className="text-sm" data-testid="archived-notice">
          {`This project was archived on ${new Date(archivedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}. It no longer accepts new feedback or replies.`}
        </p>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            Archived projects keep their pages, feedback, replies, members and invites, but stop
            accepting new feedback and replies.
          </p>
          {confirming ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm">Archive this project?</span>
              <Button
                ref={confirmRef}
                type="button"
                variant="destructive"
                disabled={pending}
                onClick={() => void archive()}
              >
                {pending ? "Archiving…" : "Confirm archive"}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={() => {
                  focusTarget.current = "opener";
                  setConfirming(false);
                }}
              >
                Cancel
              </Button>
            </div>
          ) : (
            <Button
              ref={openerRef}
              type="button"
              variant="outline"
              className="self-start"
              onClick={() => {
                focusTarget.current = "confirm";
                setConfirming(true);
              }}
            >
              Archive project
            </Button>
          )}
        </>
      )}
      {error !== null ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  );
}
