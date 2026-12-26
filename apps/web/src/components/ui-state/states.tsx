// Loading, empty, filtered-empty and error states shared by Dashboard areas (Req 29.1 to 29.3,
// 29.8). Every message is rendered as React text.
import { can, type Operation, type Role } from "@pinpoint/shared";
import { LoaderCircle } from "lucide-react";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Shown in place of loading content. `label` names the content, e.g. "projects" (Req 29.1). */
export function LoadingState({ label, className }: { label: string; className?: string }) {
  const text = `Loading ${label}…`;
  return (
    <div
      role="status"
      aria-label={text}
      aria-busy="true"
      className={cn("flex items-center gap-2 p-4 text-sm text-muted-foreground", className)}
    >
      <LoaderCircle aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />
      <span>{text}</span>
    </div>
  );
}

/**
 * A next action for an empty list. `op` is the operation the action needs; omit it for actions
 * every signed-in User may take (e.g. creating a Project).
 */
export type EmptyStateAction = { label: string; op?: Operation } & (
  { href: string; onClick?: never } | { onClick: () => void; href?: never }
);

/** The first action the Role permits, or null. A missing Role permits only actions without `op`. */
export function firstPermittedAction(
  role: Role | null,
  actions: readonly EmptyStateAction[],
): EmptyStateAction | null {
  return (
    actions.find((action) => action.op === undefined || (role !== null && can(role, action.op))) ??
    null
  );
}

/**
 * Empty list with no filters active (Req 29.2): names the missing item type and shows one control
 * for the first action in `actions` that `role` permits, or none.
 */
export function EmptyState({
  itemType,
  role,
  actions = [],
  description,
  className,
}: {
  /** Plural item type shown in the heading, e.g. "Projects" or "Feedback". */
  itemType: string;
  role: Role | null;
  /** Candidate actions in priority order. */
  actions?: readonly EmptyStateAction[];
  description?: string;
  className?: string;
}) {
  const action = firstPermittedAction(role, actions);
  return (
    <div
      className={cn(
        "flex flex-col items-center gap-3 rounded-lg border border-dashed p-8 text-center",
        className,
      )}
    >
      <p className="text-base font-medium">{`No ${itemType} yet`}</p>
      {description === undefined ? null : (
        <p className="text-sm text-muted-foreground">{description}</p>
      )}
      {action === null ? null : action.href !== undefined ? (
        <Button asChild>
          <Link href={action.href}>{action.label}</Link>
        </Button>
      ) : (
        <Button type="button" onClick={action.onClick}>
          {action.label}
        </Button>
      )}
    </div>
  );
}

/** Empty Feedback list while filters are active (Req 29.8). */
export function FilteredEmptyState({
  onClearFilters,
  itemType = "Feedback",
  className,
}: {
  onClearFilters: () => void;
  itemType?: string;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center gap-3 rounded-lg border border-dashed p-8 text-center",
        className,
      )}
    >
      <p className="text-base font-medium">{`No ${itemType} matches the active filters.`}</p>
      <Button type="button" variant="outline" onClick={onClearFilters}>
        Clear filters
      </Button>
    </div>
  );
}

/**
 * Error in the area of the failed content or form, with a retry control that re-sends the same
 * request (Req 29.3). The message is an alert, so assistive technology announces it without
 * moving focus (Req 29.10).
 */
export function ErrorState({
  message,
  onRetry,
  retryLabel = "Try again",
  className,
}: {
  message: string;
  onRetry: () => void;
  retryLabel?: string;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-start gap-3 rounded-lg border border-destructive p-4",
        className,
      )}
    >
      <p role="alert" className="text-sm text-destructive">
        {message}
      </p>
      <Button type="button" variant="outline" onClick={onRetry}>
        {retryLabel}
      </Button>
    </div>
  );
}
