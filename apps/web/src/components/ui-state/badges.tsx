// Status, Category (Req 30.6) and Priority (Req 6.7) badges. Each shows the value name as text on its own token
// color. Class names are written out in full so Tailwind finds them when scanning the source.
import {
  CATEGORY_TOKEN_KEYS,
  PRIORITY_TOKEN_KEYS,
  STATUS_TOKEN_KEYS,
  type Category,
  type CategoryTokenKey,
  type Priority,
  type PriorityTokenKey,
  type Status,
  type StatusTokenKey,
} from "@pinpoint/shared";

import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export const STATUS_BADGE_CLASSES: Readonly<Record<StatusTokenKey, string>> = {
  open: "bg-status-open",
  inProgress: "bg-status-in-progress",
  resolved: "bg-status-resolved",
};

export const CATEGORY_BADGE_CLASSES: Readonly<Record<CategoryTokenKey, string>> = {
  bug: "bg-category-bug",
  design: "bg-category-design",
  suggestion: "bg-category-suggestion",
  accessibility: "bg-category-accessibility",
  content: "bg-category-content",
  other: "bg-category-other",
};

export const PRIORITY_BADGE_CLASSES: Readonly<Record<PriorityTokenKey, string>> = {
  none: "bg-priority-none",
  low: "bg-priority-low",
  medium: "bg-priority-medium",
  high: "bg-priority-high",
  urgent: "bg-priority-urgent",
};

export function StatusBadge({ status, className }: { status: Status; className?: string }) {
  const key = STATUS_TOKEN_KEYS[status];
  return (
    <Badge variant="filled" data-status={key} className={cn(STATUS_BADGE_CLASSES[key], className)}>
      {status}
    </Badge>
  );
}

export function CategoryBadge({ category, className }: { category: Category; className?: string }) {
  const key = CATEGORY_TOKEN_KEYS[category];
  return (
    <Badge
      variant="filled"
      data-category={key}
      className={cn(CATEGORY_BADGE_CLASSES[key], className)}
    >
      {category}
    </Badge>
  );
}

/**
 * Priority badge (Req 6.7). Urgent also shows a `!` glyph, hidden from assistive technology, and
 * the visually hidden text "urgent", so Urgent is identifiable without relying on color.
 */
export function PriorityBadge({ priority, className }: { priority: Priority; className?: string }) {
  const key = PRIORITY_TOKEN_KEYS[priority];
  const urgent = priority === "Urgent";
  return (
    <Badge
      variant="filled"
      data-priority={key}
      className={cn(PRIORITY_BADGE_CLASSES[key], className)}
    >
      {urgent && (
        <span aria-hidden="true" data-testid="priority-urgent-glyph">
          !
        </span>
      )}
      <span>{priority}</span>
      {urgent && <span className="sr-only">urgent</span>}
    </Badge>
  );
}
