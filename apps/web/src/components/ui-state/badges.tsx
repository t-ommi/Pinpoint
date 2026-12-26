// Status and Category badges (Req 30.6). Each shows the value name as text on its own token
// color. Class names are written out in full so Tailwind finds them when scanning the source.
import {
  CATEGORY_TOKEN_KEYS,
  STATUS_TOKEN_KEYS,
  type Category,
  type CategoryTokenKey,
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
