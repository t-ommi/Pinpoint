// Feedback counts on `/projects/[projectId]` (Req 24.3). Pure, so the page and the property test
// (Property 44) use the same code.
import { STATUSES } from "@pinpoint/shared";
import type { Status } from "@pinpoint/shared";

export type StatusCounts = {
  /** Every Feedback item, Unlocated_Feedback included. */
  total: number;
  byStatus: Record<Status, number>;
};

/** The total and per-Status counts; `total` equals the sum of `byStatus` (Req 24.3). */
export function countByStatus(items: readonly { status: Status }[]): StatusCounts {
  const byStatus = Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<Status, number>;
  for (const item of items) byStatus[item.status] += 1;
  return { total: items.length, byStatus };
}
