"use client";
// Dashboard Feedback thread (Req 6.14, 19.1, 19.5 to 19.8, 20.6, 20.9, 24.5). Bodies are React
// text, so HTML in them is shown as literal characters (Req 19.8). The Status control renders
// only when `can(role, "feedback.status")`; a Reviewer sees the Status as text (Req 6.14, 20.6).
import { STATUSES, ReplyBodySchema, LIMITS, can } from "@pinpoint/shared";
import type { FeedbackDTO, ListResponse, ReplyDTO, Role, Status } from "@pinpoint/shared";
import Link from "next/link";
import { useCallback, useRef, useState } from "react";
import type { FormEvent } from "react";
import { BackButton } from "@/components/back-button";
import { Text } from "@/components/text";
import { Button } from "@/components/ui/button";
import {
  CategoryBadge,
  ErrorState,
  RequestFailure,
  StatusBadge,
  fetchJson,
  requestErrorFromResponse,
  toRequestError,
  useAnnounce,
} from "@/components/ui-state";
import { formatTimestamp, reviewWorkspaceHref } from "@/lib/feedback-query";
import { AnnotationBadges } from "./annotation-badges";
import { useVisiblePolling } from "./use-visible-polling";

export type ThreadViewProps = {
  projectId: string;
  role: Role;
  initialFeedback: FeedbackDTO;
  initialReplies: readonly ReplyDTO[];
  /**
   * `"sidebar"` renders the thread inside the Review_Workspace sidebar: no back link, no link to
   * the workspace, and a level-3 title. Defaults to the Dashboard thread page.
   */
  variant?: "page" | "sidebar";
  /** Called after a Status change or a Reply is saved, e.g. to refresh Pins and counts. */
  onChange?: () => void;
};

const REPLY_LENGTH_MESSAGE = `Enter a reply of ${LIMITS.replyBody.min} to ${LIMITS.replyBody.max} characters.`;

export function ThreadView({
  projectId,
  role,
  initialFeedback,
  initialReplies,
  variant = "page",
  onChange,
}: ThreadViewProps) {
  const inSidebar = variant === "sidebar";
  const announce = useAnnounce();
  const [feedback, setFeedback] = useState(initialFeedback);
  const [replies, setReplies] = useState<readonly ReplyDTO[]>(initialReplies);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  // A Status shown before the server confirms it (Req 20.9); null when none is pending.
  const [optimisticStatus, setOptimisticStatus] = useState<Status | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [replyError, setReplyError] = useState<string | null>(null);
  const [replyPending, setReplyPending] = useState(false);
  const refreshSeq = useRef(0);

  const feedbackUrl = `/api/projects/${projectId}/feedback/${feedback.id}`;
  const canChangeStatus = can(role, "feedback.status");
  const canReply = can(role, "reply.create");

  /** Refetches the Feedback and its Replies. Only the latest refresh updates state. */
  const refresh = useCallback(async (): Promise<boolean> => {
    const seq = ++refreshSeq.current;
    try {
      const [detail, list] = await Promise.all([
        fetchJson(feedbackUrl) as Promise<FeedbackDTO>,
        fetchJson(`${feedbackUrl}/replies`) as Promise<ListResponse<ReplyDTO>>,
      ]);
      if (seq !== refreshSeq.current) return true;
      setFeedback(detail);
      setReplies(list.items);
      setRefreshError(null);
      return true;
    } catch (error) {
      if (seq === refreshSeq.current) {
        setRefreshError(`The thread could not be refreshed. ${toRequestError(error).message}`);
      }
      return false;
    }
  }, [feedbackUrl]);

  useVisiblePolling(() => void refresh());

  const changeStatus = async (next: Status) => {
    if (next === feedback.status) return;
    setOptimisticStatus(next);
    setStatusError(null);
    try {
      const updated = (await fetchJson(feedbackUrl, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status: next }),
      })) as FeedbackDTO;
      // A poll that started before this change must not show the older Status.
      refreshSeq.current++;
      setFeedback((prev) => ({ ...prev, status: updated.status, resolvedAt: updated.resolvedAt }));
      announce(`Status changed to ${updated.status}.`);
      onChange?.();
    } catch (error) {
      // The saved Status is shown again (Req 20.9).
      setStatusError(`The Status change failed. ${toRequestError(error).message}`);
    } finally {
      setOptimisticStatus(null);
    }
  };

  const submitReply = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!ReplyBodySchema.safeParse(draft).success) {
      setReplyError(REPLY_LENGTH_MESSAGE);
      return;
    }
    setReplyPending(true);
    setReplyError(null);
    try {
      const res = await fetch(`${feedbackUrl}/replies`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ body: draft }),
      });
      // Only 201 counts as saved (Req 19.6).
      if (res.status !== 201) throw new RequestFailure(await requestErrorFromResponse(res));
      setDraft("");
      announce("Reply posted.");
      onChange?.();
      await refresh();
    } catch (error) {
      // The text stays in the input and no Reply is added (Req 19.6).
      setReplyError(`The Reply was not saved. ${toRequestError(error).message}`);
    } finally {
      setReplyPending(false);
    }
  };

  const shownStatus = optimisticStatus ?? feedback.status;

  return (
    <article className="flex flex-col gap-6">
      <header className="flex flex-col gap-3">
        {inSidebar ? (
          <Text as="h3" value={feedback.title} className="break-words text-lg font-semibold" />
        ) : (
          <>
            <BackButton href={`/projects/${projectId}/feedback`}>Back to Feedback</BackButton>
            <Text as="h1" value={feedback.title} className="break-words text-2xl font-semibold" />
          </>
        )}
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <CategoryBadge category={feedback.category} />
          <AnnotationBadges feedback={feedback} />
          <Text value={feedback.authorName} />
          <time dateTime={feedback.createdAt}>{formatTimestamp(feedback.createdAt)}</time>
        </div>
        <p className="break-all text-sm text-muted-foreground">{feedback.canonicalUrl}</p>
        <div className="flex flex-wrap items-center gap-3">
          {canChangeStatus ? (
            <div className="flex items-center gap-2">
              <label htmlFor="thread-status" className="text-sm font-medium">
                Status
              </label>
              <select
                id="thread-status"
                value={shownStatus}
                disabled={optimisticStatus !== null}
                onChange={(event) => void changeStatus(event.target.value as Status)}
                className="h-9 rounded-md border border-input bg-transparent px-3 text-sm focus-visible:border-ring"
              >
                {STATUSES.map((status) => (
                  <option key={status} value={status}>
                    {status}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <p className="flex items-center gap-2 text-sm">
              <span className="font-medium">Status</span>
              <StatusBadge status={shownStatus} />
            </p>
          )}
          {inSidebar ? null : (
            <Button asChild variant="outline" size="sm">
              <Link href={reviewWorkspaceHref(projectId, feedback.canonicalUrl, feedback.id)}>
                Open in review workspace
              </Link>
            </Button>
          )}
        </div>
        {statusError === null ? null : (
          <p role="alert" className="text-sm text-destructive">
            {statusError}
          </p>
        )}
      </header>

      <Text as="p" multiline value={feedback.body} />

      {refreshError === null ? null : (
        <ErrorState message={refreshError} onRetry={() => void refresh()} />
      )}

      <section aria-labelledby="replies-heading" className="flex flex-col gap-3">
        {inSidebar ? (
          <h4 id="replies-heading" className="text-base font-semibold">
            Replies
          </h4>
        ) : (
          <h2 id="replies-heading" className="text-lg font-semibold">
            Replies
          </h2>
        )}
        {replies.length === 0 ? (
          <p className="text-sm text-muted-foreground">No Replies yet.</p>
        ) : (
          <ol className="flex flex-col gap-3">
            {replies.map((reply) => (
              <li key={reply.id} className="flex flex-col gap-1 rounded-lg border p-3">
                <div className="flex flex-wrap gap-2 text-sm text-muted-foreground">
                  <Text
                    value={reply.authorName}
                    className="min-w-0 font-medium text-foreground wrap-anywhere"
                  />
                  <time dateTime={reply.createdAt}>{formatTimestamp(reply.createdAt)}</time>
                </div>
                <Text as="p" multiline value={reply.body} />
              </li>
            ))}
          </ol>
        )}
      </section>

      {canReply ? (
        <form onSubmit={submitReply} className="flex flex-col gap-2">
          <label htmlFor="reply-body" className="text-sm font-medium">
            Reply
          </label>
          <textarea
            id="reply-body"
            name="body"
            value={draft}
            maxLength={LIMITS.replyBody.max}
            rows={4}
            onChange={(event) => setDraft(event.target.value)}
            aria-invalid={replyError !== null || undefined}
            aria-describedby={replyError !== null ? "reply-error" : undefined}
            className="rounded-md border border-input bg-transparent px-3 py-2 text-sm focus-visible:border-ring"
          />
          {replyError === null ? null : (
            <p id="reply-error" role="alert" className="text-sm text-destructive">
              {replyError}
            </p>
          )}
          <Button type="submit" className="self-start" disabled={replyPending}>
            {replyPending ? "Posting…" : "Post reply"}
          </Button>
        </form>
      ) : null}
    </article>
  );
}
