// "Area", "Group · N items" and "Markup edited" indicators for the Dashboard feedback list and
// thread view (annotation-tools Req 9.1, 16.16, 17.11). Each is a text badge on the neutral
// outline token, so the meaning never depends on color alone. The DTO fields are optional and
// unvalidated, so they go through the shared parsers; a value that does not parse shows nothing,
// which treats the Feedback as element Feedback (Req 11.4).
import { parseAreaValue, parseGroupValue } from "@pinpoint/shared";
import type { FeedbackDTO } from "@pinpoint/shared";
import { Badge } from "@/components/ui/badge";
import { formatTimestamp } from "@/lib/feedback-query";

type AnnotationFields = Pick<FeedbackDTO, "area" | "group" | "markupEditedAt">;

/** Total item count of Group_Feedback (the Primary_Item plus Group_Items 2..n), or null. */
export function groupItemCount(group: unknown): number | null {
  if (group === undefined || group === null) return null;
  const parsed = parseGroupValue(group);
  return parsed.ok ? parsed.value.items.length + 1 : null;
}

export function hasArea(area: unknown): boolean {
  return area !== undefined && area !== null && parseAreaValue(area).ok;
}

/** The `markupEditedAt` time when it is a valid ISO string, else null. */
export function markupEditedTime(markupEditedAt: unknown): string | null {
  return typeof markupEditedAt === "string" && !Number.isNaN(Date.parse(markupEditedAt))
    ? markupEditedAt
    : null;
}

export function AnnotationBadges({ feedback }: { feedback: AnnotationFields }) {
  const area = hasArea(feedback.area);
  const count = groupItemCount(feedback.group);
  const editedAt = markupEditedTime(feedback.markupEditedAt);
  if (!area && count === null && editedAt === null) return null;
  return (
    <>
      {area ? <Badge variant="outline">Area</Badge> : null}
      {count === null ? null : <Badge variant="outline">{`Group · ${count} items`}</Badge>}
      {editedAt === null ? null : (
        // The time makes this badge long; let it wrap on narrow viewports.
        <Badge variant="outline" className="whitespace-normal">
          Markup edited <time dateTime={editedAt}>{formatTimestamp(editedAt)}</time>
        </Badge>
      )}
    </>
  );
}
