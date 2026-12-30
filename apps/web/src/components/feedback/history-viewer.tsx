"use client";

// History_Viewer (Req 12.9). A native <dialog> opened with showModal() that lists every Revision
// of one Feedback or Reply newest first, each with its Content_Version, saved timestamp, editor
// name and content. The newest Revision is labelled "Current" and Content_Version 1 "Original".
// Content goes through <Text>, so it is shown as plain text and HTML or markdown is not rendered.
//
// The caller owns the `open` state, as with ConfirmDialog: Escape fires the dialog's `cancel`
// event, which is prevented and mapped to `onClose`. While open, the dialog loads
// `GET historyUrl` (`{ items: RevisionDTO[] }`). On close, focus returns to `returnFocusRef`.
import type { ListResponse, RevisionDTO } from "@pinpoint/shared";
import { useCallback, useEffect, useId, useRef, useState, type RefObject } from "react";
import { Text } from "@/components/text";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState, fetchJson, toRequestError } from "@/components/ui-state";
import { formatTimestamp } from "@/lib/feedback-query";

export type HistoryViewerProps = {
  open: boolean;
  /** `/api/projects/:projectId/feedback/:feedbackId/history` or the Reply history URL. */
  historyUrl: string;
  /** Dialog title, e.g. "Feedback history" or "Reply history". */
  title?: string;
  onClose: () => void;
  returnFocusRef?: RefObject<HTMLElement | null>;
};

type LoadState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; revisions: readonly RevisionDTO[] };

/** Revisions ordered newest first (highest Content_Version first). */
export function newestFirst(revisions: readonly RevisionDTO[]): RevisionDTO[] {
  return [...revisions].sort((a, b) => b.version - a.version);
}

/** The labels a Revision carries: "Current" for the newest, "Original" for version 1. */
export function revisionLabels(revision: RevisionDTO, currentVersion: number): string[] {
  const labels: string[] = [];
  if (revision.version === currentVersion) labels.push("Current");
  if (revision.version === 1) labels.push("Original");
  return labels;
}

export function HistoryViewer({
  open,
  historyUrl,
  title = "Edit history",
  onClose,
  returnFocusRef,
}: HistoryViewerProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const loadSeq = useRef(0);

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    setState({ kind: "loading" });
    try {
      const body = (await fetchJson(historyUrl)) as ListResponse<RevisionDTO>;
      if (seq === loadSeq.current) setState({ kind: "ready", revisions: body.items });
    } catch (error) {
      if (seq === loadSeq.current) {
        setState({
          kind: "error",
          message: `The history could not be loaded. ${toRequestError(error).message}`,
        });
      }
    }
  }, [historyUrl]);

  useEffect(() => {
    if (open) void load();
    else loadSeq.current++;
  }, [open, load]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
      const target = returnFocusRef?.current;
      if (target?.isConnected) target.focus();
    }
  }, [open, returnFocusRef]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handleCancel = (event: Event) => {
      event.preventDefault();
      onCloseRef.current();
    };
    dialog.addEventListener("cancel", handleCancel);
    return () => dialog.removeEventListener("cancel", handleCancel);
  }, []);

  // Close without returning focus if the dialog unmounts while open.
  useEffect(() => {
    const dialog = dialogRef.current;
    return () => {
      if (dialog?.open) dialog.close();
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className="m-auto w-full max-w-2xl rounded-lg border bg-background p-6 text-foreground shadow-lg backdrop:bg-black/50"
    >
      <Text as="h2" id={titleId} className="text-lg font-semibold" value={title} />
      <div className="mt-4 max-h-[60vh] overflow-y-auto">
        {open && state.kind === "loading" && <LoadingState label="history" />}
        {open && state.kind === "error" && (
          <ErrorState message={state.message} onRetry={() => void load()} />
        )}
        {open && state.kind === "ready" && <RevisionList revisions={state.revisions} />}
      </div>
      <div className="mt-6 flex justify-end">
        <Button type="button" variant="outline" onClick={() => onClose()}>
          Close
        </Button>
      </div>
    </dialog>
  );
}

/** The Revisions newest first. Exported for callers that already hold the Revisions. */
export function RevisionList({ revisions }: { revisions: readonly RevisionDTO[] }) {
  if (revisions.length === 0) {
    return <p className="text-sm text-muted-foreground">No history is available.</p>;
  }
  const ordered = newestFirst(revisions);
  const currentVersion = ordered[0]!.version;
  return (
    <ol className="flex flex-col gap-4">
      {ordered.map((revision) => {
        const labels = revisionLabels(revision, currentVersion);
        return (
          <li
            key={revision.version}
            aria-label={`Version ${revision.version}${labels.length ? `, ${labels.join(", ")}` : ""}`}
            className="flex flex-col gap-2 rounded-md border p-4"
          >
            <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <span className="font-medium text-foreground">{`Version ${revision.version}`}</span>
              {labels.map((label) => (
                <span
                  key={label}
                  className="rounded-full border px-2 py-0.5 text-xs font-medium text-foreground"
                >
                  {label}
                </span>
              ))}
              <Text value={revision.editorName} />
              <time dateTime={revision.savedAt}>{formatTimestamp(revision.savedAt)}</time>
            </div>
            {revision.title !== undefined && (
              <Text as="h3" value={revision.title} className="break-words font-semibold" />
            )}
            {revision.category !== undefined && (
              <Text value={`Category: ${revision.category}`} className="text-sm" />
            )}
            <Text as="p" multiline value={revision.body} className="text-sm" />
          </li>
        );
      })}
    </ol>
  );
}
