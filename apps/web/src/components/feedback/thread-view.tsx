"use client";
// Dashboard Feedback thread (Req 6.5, 6.6, 6.14, 9.1 to 9.6, 9.12 to 9.15, 10.1 to 10.4, 10.11,
// 10.12, 11.1, 11.2, 12.7, 12.8, 13.1, 13.2, 13.9, 13.10, 14.1, 14.2, 14.7, 14.8, 19.1, 19.5 to
// 19.8, 20.6, 20.9, 24.5). Bodies are React text, so HTML in them is shown as literal characters
// (Req 19.8). Controls render only when the Role and authorship allow them: `can` for Status and
// Reply creation, `canOnItem` for Priority, edit, delete and history (Req 16.4).
import {
  CATEGORIES,
  ContentEditInput,
  LIMITS,
  ReplyBodySchema,
  SELECTABLE_PRIORITIES,
  STATUSES,
  can,
  canOnItem,
  parseAnchorValue,
  joinFeedbackText,
  splitFeedbackText,
} from "@pinpoint/shared";
import type {
  Category,
  FeedbackDTO,
  ListResponse,
  Priority,
  ReplyDTO,
  Role,
  Status,
} from "@pinpoint/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import { BackButton } from "@/components/back-button";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Text } from "@/components/text";
import { Button } from "@/components/ui/button";
import {
  CategoryBadge,
  ErrorState,
  PriorityBadge,
  RequestFailure,
  StatusBadge,
  fetchJson,
  requestErrorFromResponse,
  toRequestError,
  useAnnounce,
} from "@/components/ui-state";
import { formatTimestamp, reviewWorkspaceHref } from "@/lib/feedback-query";
import { RECREATE_PARAM } from "@/lib/review-workspace";
import { EditedMarker } from "./edited-marker";
import { EnvironmentSection } from "./environment-section";
import { HistoryViewer } from "./history-viewer";
import { AnnotationBadges } from "./annotation-badges";
import { useVisiblePolling } from "./use-visible-polling";

export type ThreadViewProps = {
  projectId: string;
  role: Role;
  /**
   * The signed-in User's ID, used to decide authorship for edit, delete and history controls.
   * Without it no item counts as the User's own.
   */
  userId?: string;
  initialFeedback: FeedbackDTO;
  initialReplies: readonly ReplyDTO[];
  /**
   * `"sidebar"` renders the thread inside the Review_Workspace sidebar: no back link, no link to
   * the workspace, no Recreate link (the sidebar entry has its own Recreate control) and a
   * level-3 title. Defaults to the Dashboard thread page.
   */
  variant?: "page" | "sidebar";
  /** Called after a Status change, edit, deletion or Reply is saved, e.g. to refresh Pins and counts. */
  onChange?: () => void;
};

const REPLY_LENGTH_MESSAGE = `Enter a reply of ${LIMITS.replyBody.min} to ${LIMITS.replyBody.max} characters.`;
const FEEDBACK_EDIT_MESSAGE = `Enter text whose first line is 1 to ${LIMITS.feedbackTitle.max} characters, with at most ${LIMITS.feedbackBody.max} characters after it.`;
const EDIT_CONFIRM_TEXT =
  "This change will be marked as edited and recorded in the revision history.";
const CHANGED_ELSEWHERE =
  "This item was changed elsewhere. Its latest saved content is shown below.";

type EditResult<T> =
  | { kind: "ok"; item: T }
  | { kind: "conflict"; latest: T | null }
  | { kind: "error"; message: string };

/** Sends a Content_Edit. A 409 carries the item as currently stored in `current` (Req 9.12). */
async function sendEdit<T>(url: string, payload: unknown): Promise<EditResult<T>> {
  try {
    const res = await fetch(url, {
      method: "PATCH",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (res.status === 200) return { kind: "ok", item: (await res.json()) as T };
    if (res.status === 409) {
      const body = (await res.json().catch(() => null)) as { current?: T } | null;
      return { kind: "conflict", latest: body?.current ?? null };
    }
    throw new RequestFailure(await requestErrorFromResponse(res));
  } catch (error) {
    return { kind: "error", message: toRequestError(error).message };
  }
}

/** Sends a DELETE; resolves to an error message, or null when the API confirmed with 204. */
async function sendDelete(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, { method: "DELETE", credentials: "same-origin" });
    if (res.status !== 204) throw new RequestFailure(await requestErrorFromResponse(res));
    return null;
  } catch (error) {
    return toRequestError(error).message;
  }
}

/** Returns a function that, once called, moves focus to `ref` after `active` next becomes false. */
function useFocusAfter(active: boolean, ref: { current: HTMLElement | null }) {
  const wanted = useRef(false);
  useEffect(() => {
    if (!active && wanted.current) {
      wanted.current = false;
      ref.current?.focus();
    }
  }, [active, ref]);
  return () => {
    wanted.current = true;
  };
}

export function ThreadView({
  projectId,
  role,
  userId,
  initialFeedback,
  initialReplies,
  variant = "page",
  onChange,
}: ThreadViewProps) {
  const inSidebar = variant === "sidebar";
  const announce = useAnnounce();
  const router = useRouter();
  const [feedback, setFeedback] = useState(initialFeedback);
  const [replies, setReplies] = useState<readonly ReplyDTO[]>(initialReplies);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  // A Status shown before the server confirms it (Req 20.9); null when none is pending.
  const [optimisticStatus, setOptimisticStatus] = useState<Status | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  // Same for Priority (Req 6.6).
  const [optimisticPriority, setOptimisticPriority] = useState<Priority | null>(null);
  const [priorityError, setPriorityError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [replyError, setReplyError] = useState<string | null>(null);
  const [replyPending, setReplyPending] = useState(false);
  const refreshSeq = useRef(0);

  // Feedback edit form (Req 9.2 to 9.6, 9.12 to 9.15).
  const [editing, setEditing] = useState(false);
  const [editText, setEditText] = useState("");
  const [editCategory, setEditCategory] = useState<Category>(initialFeedback.category);
  const [editVersion, setEditVersion] = useState(initialFeedback.contentVersion);
  const [editError, setEditError] = useState<string | null>(null);
  const [editConflict, setEditConflict] = useState<FeedbackDTO | null>(null);
  const [editConfirmOpen, setEditConfirmOpen] = useState(false);
  const [editPending, setEditPending] = useState(false);
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const editTextRef = useRef<HTMLTextAreaElement>(null);
  const saveButtonRef = useRef<HTMLButtonElement>(null);
  const focusEditButtonLater = useFocusAfter(editing, editButtonRef);

  // Feedback deletion (Req 13.1, 13.2, 13.9, 13.10).
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deletePending, setDeletePending] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleted, setDeleted] = useState(false);
  const deleteButtonRef = useRef<HTMLButtonElement>(null);

  const [historyOpen, setHistoryOpen] = useState(false);
  const historyButtonRef = useRef<HTMLButtonElement>(null);
  const repliesHeadingRef = useRef<HTMLHeadingElement>(null);

  const feedbackUrl = `/api/projects/${projectId}/feedback/${feedback.id}`;
  const isAuthor = userId !== undefined && feedback.authorId === userId;
  const canChangeStatus = can(role, "feedback.status");
  const canReply = can(role, "reply.create");
  const canChangePriority = canOnItem(role, "feedback.priority", isAuthor);
  const canEdit = canOnItem(role, "feedback.edit", isAuthor);
  const canDelete = canOnItem(role, "feedback.delete", isAuthor);
  const canViewHistory = canOnItem(role, "feedback.history", isAuthor);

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

  const changePriority = async (next: Priority) => {
    if (next === feedback.priority) return;
    setOptimisticPriority(next);
    setPriorityError(null);
    try {
      const updated = (await fetchJson(feedbackUrl, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ priority: next }),
      })) as FeedbackDTO;
      refreshSeq.current++;
      setFeedback((prev) => ({ ...prev, priority: updated.priority }));
      announce(`Priority changed to ${updated.priority}.`);
      onChange?.();
    } catch (error) {
      // The saved Priority is shown again (Req 6.6).
      setPriorityError(`The Priority change failed. ${toRequestError(error).message}`);
    } finally {
      setOptimisticPriority(null);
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

  // --- Feedback edit -------------------------------------------------------------------------

  const startEdit = () => {
    setEditText(joinFeedbackText(feedback.title, feedback.body));
    setEditCategory(feedback.category);
    setEditVersion(feedback.contentVersion);
    setEditError(null);
    setEditConflict(null);
    setEditing(true);
  };
  useEffect(() => {
    if (editing) editTextRef.current?.focus();
  }, [editing]);

  const cancelEdit = () => {
    setEditConfirmOpen(false);
    setEditing(false);
    setEditError(null);
    setEditConflict(null);
    focusEditButtonLater();
  };

  const requestEditSave = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const { title, body } = splitFeedbackText(editText);
    const parsed = ContentEditInput.safeParse({
      title,
      body,
      category: editCategory,
      expectedVersion: editVersion,
    });
    if (!parsed.success) {
      setEditError(FEEDBACK_EDIT_MESSAGE);
      return;
    }
    setEditError(null);
    setEditConfirmOpen(true);
  };

  const confirmEdit = async () => {
    const { title, body } = splitFeedbackText(editText);
    setEditPending(true);
    const result = await sendEdit<FeedbackDTO>(feedbackUrl, {
      title,
      body,
      category: editCategory,
      expectedVersion: editVersion,
    });
    setEditPending(false);
    setEditConfirmOpen(false);
    if (result.kind === "ok") {
      refreshSeq.current++;
      setFeedback(result.item);
      setEditing(false);
      setEditConflict(null);
      focusEditButtonLater();
      announce("Change saved.");
      onChange?.();
    } else if (result.kind === "conflict") {
      // Keep the entered text; show the latest saved content beside the form (Req 9.12).
      const latest = result.latest ?? (await fetchLatest(feedbackUrl));
      if (latest !== null) {
        setEditConflict(latest);
        setEditVersion(latest.contentVersion);
      }
      setEditError(CHANGED_ELSEWHERE);
    } else {
      setEditError(`The change was not saved. ${result.message}`);
    }
  };

  // --- Feedback delete -----------------------------------------------------------------------

  const confirmDelete = async () => {
    setDeletePending(true);
    setDeleteError(null);
    const failure = await sendDelete(feedbackUrl);
    setDeletePending(false);
    setDeleteOpen(false);
    if (failure !== null) {
      setDeleteError(`The Feedback was not deleted. ${failure}`);
      return;
    }
    refreshSeq.current++;
    setDeleted(true);
    announce("Feedback deleted.");
    onChange?.();
    if (!inSidebar) router.push(`/projects/${projectId}/feedback`);
  };

  if (deleted) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        This Feedback was deleted.
      </p>
    );
  }

  const parsedAnchor = parseAnchorValue(feedback.anchor);
  const storedAnchor = parsedAnchor.ok ? parsedAnchor.value : null;
  const shownStatus = optimisticStatus ?? feedback.status;
  const shownPriority = optimisticPriority ?? feedback.priority;
  const replyHistoryAllowed = (reply: ReplyDTO) =>
    canOnItem(role, "reply.history", userId !== undefined && reply.authorId === userId);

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
          <PriorityBadge priority={shownPriority} />
          <time dateTime={feedback.createdAt}>{formatTimestamp(feedback.createdAt)}</time>
          <EditedMarker contentVersion={feedback.contentVersion} editedAt={feedback.editedAt} />
          {canViewHistory && feedback.contentVersion > 1 ? (
            <Button
              ref={historyButtonRef}
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setHistoryOpen(true)}
            >
              View history
            </Button>
          ) : null}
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
          {canChangePriority ? (
            <div className="flex items-center gap-2">
              <label htmlFor="thread-priority" className="text-sm font-medium">
                Priority
              </label>
              <select
                id="thread-priority"
                value={shownPriority}
                disabled={optimisticPriority !== null}
                onChange={(event) => void changePriority(event.target.value as Priority)}
                className="h-9 rounded-md border border-input bg-transparent px-3 text-sm focus-visible:border-ring"
              >
                {shownPriority === "None" ? (
                  <option value="None" disabled>
                    None
                  </option>
                ) : null}
                {SELECTABLE_PRIORITIES.map((priority) => (
                  <option key={priority} value={priority}>
                    {priority}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
          {inSidebar ? null : (
            <>
              <Button asChild variant="outline" size="sm">
                <Link href={reviewWorkspaceHref(projectId, feedback.canonicalUrl, feedback.id)}>
                  Open in review workspace
                </Link>
              </Button>
              <Button asChild variant="outline" size="sm">
                <Link
                  href={`/projects/${encodeURIComponent(projectId)}/review?${RECREATE_PARAM}=${encodeURIComponent(feedback.id)}`}
                >
                  Recreate
                </Link>
              </Button>
            </>
          )}
          {canEdit && !editing ? (
            <Button
              ref={editButtonRef}
              type="button"
              variant="outline"
              size="sm"
              onClick={startEdit}
            >
              Edit
            </Button>
          ) : null}
          {canDelete ? (
            <Button
              ref={deleteButtonRef}
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setDeleteOpen(true)}
            >
              Delete
            </Button>
          ) : null}
        </div>
        {statusError === null ? null : (
          <p role="alert" className="text-sm text-destructive">
            {statusError}
          </p>
        )}
        {priorityError === null ? null : (
          <p role="alert" className="text-sm text-destructive">
            {priorityError}
          </p>
        )}
        {deleteError === null ? null : (
          <p role="alert" className="text-sm text-destructive">
            {deleteError}
          </p>
        )}
      </header>

      {editing ? (
        <div className="flex flex-col gap-3 md:flex-row">
          <form
            onSubmit={requestEditSave}
            onKeyDown={(event: KeyboardEvent<HTMLFormElement>) => {
              if (event.key === "Escape" && !editConfirmOpen) cancelEdit();
            }}
            className="flex min-w-0 flex-1 flex-col gap-2"
          >
            <label htmlFor="feedback-edit-text" className="text-sm font-medium">
              Feedback text
            </label>
            <textarea
              id="feedback-edit-text"
              ref={editTextRef}
              value={editText}
              rows={6}
              onChange={(event) => setEditText(event.target.value)}
              aria-invalid={editError !== null || undefined}
              aria-describedby={editError !== null ? "feedback-edit-error" : undefined}
              className="rounded-md border border-input bg-transparent px-3 py-2 text-sm focus-visible:border-ring"
            />
            <label htmlFor="feedback-edit-category" className="text-sm font-medium">
              Edit category
            </label>
            <select
              id="feedback-edit-category"
              value={editCategory}
              onChange={(event) => setEditCategory(event.target.value as Category)}
              className="h-9 self-start rounded-md border border-input bg-transparent px-3 text-sm focus-visible:border-ring"
            >
              {CATEGORIES.map((category) => (
                <option key={category} value={category}>
                  {category}
                </option>
              ))}
            </select>
            {editError === null ? null : (
              <p id="feedback-edit-error" role="alert" className="text-sm text-destructive">
                {editError}
              </p>
            )}
            <div className="flex gap-2">
              <Button ref={saveButtonRef} type="submit" disabled={editPending}>
                Save
              </Button>
              <Button type="button" variant="outline" onClick={cancelEdit} disabled={editPending}>
                Cancel
              </Button>
            </div>
          </form>
          {editConflict === null ? null : (
            <aside
              aria-label="Latest saved content"
              className="flex min-w-0 flex-1 flex-col gap-2 rounded-lg border p-3"
            >
              <p className="text-sm font-medium">Latest saved content</p>
              <Text as="p" value={editConflict.title} className="break-words font-semibold" />
              <Text as="p" multiline value={editConflict.body} />
              <Text value={`Category: ${editConflict.category}`} className="text-sm" />
            </aside>
          )}
        </div>
      ) : (
        <Text as="p" multiline value={feedback.body} />
      )}

      <EnvironmentSection
        environment={feedback.environment}
        canonicalUrl={feedback.canonicalUrl}
        anchor={storedAnchor}
        headingLevel={inSidebar ? "h4" : "h2"}
      />

      {refreshError === null ? null : (
        <ErrorState message={refreshError} onRetry={() => void refresh()} />
      )}

      <section aria-labelledby="replies-heading" className="flex flex-col gap-3">
        {inSidebar ? (
          <h4
            id="replies-heading"
            ref={repliesHeadingRef}
            tabIndex={-1}
            className="text-base font-semibold"
          >
            Replies
          </h4>
        ) : (
          <h2
            id="replies-heading"
            ref={repliesHeadingRef}
            tabIndex={-1}
            className="text-lg font-semibold"
          >
            Replies
          </h2>
        )}
        {replies.length === 0 ? (
          <p className="text-sm text-muted-foreground">No Replies yet.</p>
        ) : (
          <ol className="flex flex-col gap-3">
            {replies.map((reply) => (
              <ReplyItem
                key={reply.id}
                reply={reply}
                role={role}
                isAuthor={userId !== undefined && reply.authorId === userId}
                canViewHistory={replyHistoryAllowed(reply)}
                replyUrl={`${feedbackUrl}/replies/${reply.id}`}
                onSaved={(updated) => {
                  refreshSeq.current++;
                  setReplies((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
                  onChange?.();
                }}
                onDeleted={() => {
                  refreshSeq.current++;
                  setReplies((prev) => prev.filter((r) => r.id !== reply.id));
                  repliesHeadingRef.current?.focus();
                  onChange?.();
                }}
              />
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

      <ConfirmDialog
        open={editConfirmOpen}
        title="Save this change?"
        description={EDIT_CONFIRM_TEXT}
        confirmLabel="Save change"
        pending={editPending}
        onConfirm={() => void confirmEdit()}
        onCancel={() => setEditConfirmOpen(false)}
        returnFocusRef={saveButtonRef}
      />
      <ConfirmDialog
        open={deleteOpen}
        title="Delete this Feedback?"
        description={
          deleteOpen ? (
            <>
              <Text
                as="p"
                value={feedback.title}
                className="break-words font-medium text-foreground"
              />
              <p>The Feedback and its Replies will be hidden from the Project.</p>
            </>
          ) : null
        }
        confirmLabel="Delete Feedback"
        confirmVariant="destructive"
        pending={deletePending}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleteOpen(false)}
        returnFocusRef={deleteButtonRef}
      />
      <HistoryViewer
        open={historyOpen}
        historyUrl={`${feedbackUrl}/history`}
        title="Feedback history"
        onClose={() => setHistoryOpen(false)}
        returnFocusRef={historyButtonRef}
      />
    </article>
  );
}

async function fetchLatest<T>(url: string): Promise<T | null> {
  try {
    return (await fetchJson(url)) as T;
  } catch {
    return null;
  }
}

type ReplyItemProps = {
  reply: ReplyDTO;
  role: Role;
  isAuthor: boolean;
  canViewHistory: boolean;
  /** `/api/projects/:projectId/feedback/:feedbackId/replies/:replyId` */
  replyUrl: string;
  onSaved: (updated: ReplyDTO) => void;
  onDeleted: () => void;
};

/** One Reply with its edit form, Edit_Confirmation, Delete_Confirmation and history control. */
function ReplyItem({
  reply,
  role,
  isAuthor,
  canViewHistory,
  replyUrl,
  onSaved,
  onDeleted,
}: ReplyItemProps) {
  const announce = useAnnounce();
  const canEdit = canOnItem(role, "reply.edit", isAuthor);
  const canDelete = canOnItem(role, "reply.delete", isAuthor);

  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const [version, setVersion] = useState(reply.contentVersion);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<ReplyDTO | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deletePending, setDeletePending] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const saveButtonRef = useRef<HTMLButtonElement>(null);
  const deleteButtonRef = useRef<HTMLButtonElement>(null);
  const historyButtonRef = useRef<HTMLButtonElement>(null);
  const focusEditButtonLater = useFocusAfter(editing, editButtonRef);

  useEffect(() => {
    if (editing) textRef.current?.focus();
  }, [editing]);

  const startEdit = () => {
    setText(reply.body);
    setVersion(reply.contentVersion);
    setError(null);
    setConflict(null);
    setEditing(true);
  };
  const cancelEdit = () => {
    setConfirmOpen(false);
    setEditing(false);
    setError(null);
    setConflict(null);
    focusEditButtonLater();
  };
  const requestSave = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!ReplyBodySchema.safeParse(text).success) {
      setError(REPLY_LENGTH_MESSAGE);
      return;
    }
    setError(null);
    setConfirmOpen(true);
  };
  const confirmSave = async () => {
    setPending(true);
    const result = await sendEdit<ReplyDTO>(replyUrl, { body: text, expectedVersion: version });
    setPending(false);
    setConfirmOpen(false);
    if (result.kind === "ok") {
      setEditing(false);
      setConflict(null);
      focusEditButtonLater();
      announce("Change saved.");
      onSaved(result.item);
    } else if (result.kind === "conflict") {
      const latest = result.latest ?? (await fetchLatest<ReplyDTO>(replyUrl));
      if (latest !== null) {
        setConflict(latest);
        setVersion(latest.contentVersion);
      }
      setError(CHANGED_ELSEWHERE);
    } else {
      setError(`The change was not saved. ${result.message}`);
    }
  };
  const confirmDelete = async () => {
    setDeletePending(true);
    setDeleteError(null);
    const failure = await sendDelete(replyUrl);
    setDeletePending(false);
    setDeleteOpen(false);
    if (failure !== null) {
      setDeleteError(`The Reply was not deleted. ${failure}`);
      return;
    }
    announce("Reply deleted.");
    onDeleted();
  };

  const excerpt = Array.from(reply.body).slice(0, 100).join("");
  const excerptText = excerpt.length < reply.body.length ? `${excerpt}…` : excerpt;

  return (
    <li className="flex flex-col gap-1 rounded-lg border p-3">
      <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <Text
          value={reply.authorName}
          className="min-w-0 font-medium text-foreground wrap-anywhere"
        />
        <time dateTime={reply.createdAt}>{formatTimestamp(reply.createdAt)}</time>
        <EditedMarker contentVersion={reply.contentVersion} editedAt={reply.editedAt} />
        {canViewHistory && reply.contentVersion > 1 ? (
          <Button
            ref={historyButtonRef}
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setHistoryOpen(true)}
          >
            View Reply history
          </Button>
        ) : null}
        {canEdit && !editing ? (
          <Button ref={editButtonRef} type="button" variant="outline" size="sm" onClick={startEdit}>
            Edit Reply
          </Button>
        ) : null}
        {canDelete ? (
          <Button
            ref={deleteButtonRef}
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setDeleteOpen(true)}
          >
            Delete Reply
          </Button>
        ) : null}
      </div>
      {editing ? (
        <div className="flex flex-col gap-3">
          <form
            onSubmit={requestSave}
            onKeyDown={(event: KeyboardEvent<HTMLFormElement>) => {
              if (event.key === "Escape" && !confirmOpen) cancelEdit();
            }}
            className="flex flex-col gap-2"
          >
            <label htmlFor={`reply-edit-${reply.id}`} className="text-sm font-medium">
              Reply text
            </label>
            <textarea
              id={`reply-edit-${reply.id}`}
              ref={textRef}
              value={text}
              rows={4}
              onChange={(event) => setText(event.target.value)}
              aria-invalid={error !== null || undefined}
              aria-describedby={error !== null ? `reply-edit-error-${reply.id}` : undefined}
              className="rounded-md border border-input bg-transparent px-3 py-2 text-sm focus-visible:border-ring"
            />
            {error === null ? null : (
              <p
                id={`reply-edit-error-${reply.id}`}
                role="alert"
                className="text-sm text-destructive"
              >
                {error}
              </p>
            )}
            <div className="flex gap-2">
              <Button ref={saveButtonRef} type="submit" disabled={pending}>
                Save Reply
              </Button>
              <Button type="button" variant="outline" onClick={cancelEdit} disabled={pending}>
                Cancel
              </Button>
            </div>
          </form>
          {conflict === null ? null : (
            <aside
              aria-label="Latest saved Reply"
              className="flex flex-col gap-1 rounded-lg border p-3"
            >
              <p className="text-sm font-medium">Latest saved content</p>
              <Text as="p" multiline value={conflict.body} />
            </aside>
          )}
        </div>
      ) : (
        <Text as="p" multiline value={reply.body} />
      )}
      {deleteError === null ? null : (
        <p role="alert" className="text-sm text-destructive">
          {deleteError}
        </p>
      )}
      <ConfirmDialog
        open={confirmOpen}
        title="Save this change?"
        description={EDIT_CONFIRM_TEXT}
        confirmLabel="Save change"
        pending={pending}
        onConfirm={() => void confirmSave()}
        onCancel={() => setConfirmOpen(false)}
        returnFocusRef={saveButtonRef}
      />
      <ConfirmDialog
        open={deleteOpen}
        title="Delete this Reply?"
        description={
          deleteOpen ? (
            <>
              <Text as="p" multiline value={excerptText} className="break-words text-foreground" />
              <p>The Reply will be hidden from the thread.</p>
            </>
          ) : null
        }
        confirmLabel="Delete Reply"
        confirmVariant="destructive"
        pending={deletePending}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleteOpen(false)}
        returnFocusRef={deleteButtonRef}
      />
      <HistoryViewer
        open={historyOpen}
        historyUrl={`${replyUrl}/history`}
        title="Reply history"
        onClose={() => setHistoryOpen(false)}
        returnFocusRef={historyButtonRef}
      />
    </li>
  );
}
