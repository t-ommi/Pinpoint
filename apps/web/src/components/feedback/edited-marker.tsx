// Edited_Marker (Req 11.1, 11.2, 11.4). Shown beside a creation time when the Content_Version is
// above 1. The time of the latest Content_Edit is the marker's accessible description and a
// visible tooltip on pointer hover and keyboard focus.
import { useId } from "react";
import { formatTimestamp } from "@/lib/feedback-query";

export function EditedMarker({
  contentVersion,
  editedAt,
}: {
  contentVersion: number;
  editedAt: string | null;
}) {
  const tooltipId = useId();
  if (contentVersion <= 1) return null;
  const description = editedAt === null ? "Edited" : `Edited ${formatTimestamp(editedAt)}`;
  return (
    <span
      tabIndex={0}
      aria-describedby={tooltipId}
      data-testid="edited-marker"
      className="group relative cursor-help rounded-sm text-xs italic text-muted-foreground underline decoration-dotted"
    >
      (edited)
      <span
        id={tooltipId}
        role="tooltip"
        className="pointer-events-none invisible absolute left-0 top-full z-10 mt-1 whitespace-nowrap rounded-md border bg-background px-2 py-1 text-xs not-italic text-foreground shadow group-hover:visible group-focus:visible"
      >
        {description}
      </span>
    </span>
  );
}
