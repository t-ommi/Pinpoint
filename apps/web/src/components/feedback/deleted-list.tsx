"use client";

// Deleted_View list (Req 15.4, 15.8). Entries are Deleted_Items with their content as plain text
// and a view history control that opens the History_Viewer. A deleted Feedback lists its
// Visible_Replies under it; a Reply deleted on its own is a separate entry. Further pages load
// with the cursor of `GET /api/projects/:projectId/deleted`.
import type { DeletedItemDTO, ListResponse } from "@pinpoint/shared";
import { useRef, useState } from "react";
import { Text } from "@/components/text";
import { Button } from "@/components/ui/button";
import { ErrorState, fetchJson, toRequestError } from "@/components/ui-state";
import { formatTimestamp } from "@/lib/feedback-query";
import { HistoryViewer } from "./history-viewer";

type HistoryTarget = { url: string; title: string };

const itemId = (item: DeletedItemDTO): string =>
  item.type === "Feedback" ? item.feedback.id : item.reply.id;

function historyTarget(projectId: string, item: DeletedItemDTO): HistoryTarget {
  const base = `/api/projects/${projectId}/feedback`;
  return item.type === "Feedback"
    ? { url: `${base}/${item.feedback.id}/history`, title: "Feedback history" }
    : {
        url: `${base}/${item.reply.feedbackId}/replies/${item.reply.id}/history`,
        title: "Reply history",
      };
}

export function DeletedList({
  projectId,
  initial,
}: {
  projectId: string;
  initial: ListResponse<DeletedItemDTO>;
}) {
  const [items, setItems] = useState<DeletedItemDTO[]>(initial.items);
  const [nextCursor, setNextCursor] = useState<string | undefined>(initial.nextCursor);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<HistoryTarget | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  async function loadMore() {
    if (nextCursor === undefined) return;
    setLoading(true);
    setError(null);
    try {
      const body = (await fetchJson(
        `/api/projects/${projectId}/deleted?cursor=${encodeURIComponent(nextCursor)}`,
      )) as ListResponse<DeletedItemDTO>;
      setItems((current) => {
        const seen = new Set(current.map(itemId));
        return [...current, ...body.items.filter((item) => !seen.has(itemId(item)))];
      });
      setNextCursor(body.nextCursor);
    } catch (e) {
      setError(`More deleted items could not be loaded. ${toRequestError(e).message}`);
    } finally {
      setLoading(false);
    }
  }

  if (items.length === 0) {
    return <p className="text-sm text-muted-foreground">There are no deleted items.</p>;
  }

  return (
    <>
      <ul className="flex flex-col gap-4">
        {items.map((item) => (
          <li
            key={`${item.type}-${itemId(item)}`}
            className="flex flex-col gap-3 rounded-md border p-4"
          >
            <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <span className="rounded-full border px-2 py-0.5 text-xs font-medium text-foreground">
                {item.type}
              </span>
              <Text value={item.canonicalUrl} className="break-all" />
            </div>
            {item.type === "Feedback" ? (
              <>
                <Text as="h2" value={item.feedback.title} className="break-words font-semibold" />
                <Text as="p" multiline value={item.feedback.body} className="text-sm" />
                <Text
                  value={`By ${item.feedback.authorName} on ${formatTimestamp(item.feedback.createdAt)}`}
                  className="text-sm text-muted-foreground"
                />
              </>
            ) : (
              <>
                <Text
                  value={`Reply to: ${item.feedbackTitle}`}
                  className="break-words text-sm font-semibold"
                />
                <Text as="p" multiline value={item.reply.body} className="text-sm" />
                <Text
                  value={`By ${item.reply.authorName} on ${formatTimestamp(item.reply.createdAt)}`}
                  className="text-sm text-muted-foreground"
                />
              </>
            )}
            <p className="text-sm text-muted-foreground">
              <span>Deleted by </span>
              <Text value={item.deletedByName} />
              <span> on </span>
              <time dateTime={item.deletedAt}>{formatTimestamp(item.deletedAt)}</time>
            </p>
            {item.type === "Feedback" && item.replies.length > 0 && (
              <ul aria-label="Replies" className="flex flex-col gap-2 border-l-2 pl-4">
                {item.replies.map((reply) => (
                  <li key={reply.id} className="flex flex-col gap-1">
                    <Text as="p" multiline value={reply.body} className="text-sm" />
                    <Text
                      value={`${reply.authorName}, ${formatTimestamp(reply.createdAt)}`}
                      className="text-xs text-muted-foreground"
                    />
                  </li>
                ))}
              </ul>
            )}
            <div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={(event) => {
                  returnFocusRef.current = event.currentTarget;
                  setHistory(historyTarget(projectId, item));
                }}
              >
                View history
              </Button>
            </div>
          </li>
        ))}
      </ul>
      {error !== null && <ErrorState message={error} onRetry={() => void loadMore()} />}
      {nextCursor !== undefined && (
        <Button
          type="button"
          variant="outline"
          className="self-start"
          disabled={loading}
          onClick={() => void loadMore()}
        >
          {loading ? "Loading…" : "Load more"}
        </Button>
      )}
      <HistoryViewer
        open={history !== null}
        historyUrl={history?.url ?? ""}
        title={history?.title}
        onClose={() => setHistory(null)}
        returnFocusRef={returnFocusRef}
      />
    </>
  );
}
