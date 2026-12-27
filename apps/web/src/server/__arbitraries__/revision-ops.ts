// Operation sequences on one Feedback and its Replies, for the Revision_History invariant
// (feedback-improvements Property 17). Content is drawn from a small alphabet so generated edits
// often repeat the stored content and exercise the no-op path too.
import { CATEGORIES, SELECTABLE_PRIORITIES, STATUSES } from "@pinpoint/shared";
import type { Anchor, Category, SelectablePriority, Status } from "@pinpoint/shared";
import fc from "fast-check";

/** How an edit picks its `expectedVersion` relative to the stored Content_Version. */
export type VersionChoice = "current" | "stale" | "missing";

export type RevisionOp =
  | {
      kind: "feedbackEdit";
      version: VersionChoice;
      /** Offset used to derive a stale version; ignored otherwise. */
      staleBy: number;
      title: string;
      body: string;
      category: Category;
    }
  /** A Content_Edit that resends the stored content with the current version. */
  | { kind: "feedbackNoop" }
  | { kind: "triage"; status?: Status; priority?: SelectablePriority; anchor?: Anchor }
  | { kind: "replyCreate"; body: string }
  | { kind: "replyEdit"; replyIndex: number; version: VersionChoice; staleBy: number; body: string }
  /** A Reply edit that resends the stored body with the current version. */
  | { kind: "replyNoop"; replyIndex: number };

/** Trimmed, non-empty content from a small alphabet. */
export const contentText = fc
  .array(fc.constantFrom("a", "b", "c"), { minLength: 1, maxLength: 3 })
  .map((chars) => chars.join(""));

export function anchorAt(relativeX: number): Anchor {
  return {
    version: 1,
    tagName: "button",
    selector: "#cta",
    stableAttributes: { id: "cta" },
    ariaLabel: null,
    textExcerpt: "Get started",
    relativeX,
    relativeY: 0.25,
    viewportWidth: 1280,
    viewportHeight: 800,
  };
}

const versionChoice = fc.constantFrom<VersionChoice>("current", "current", "stale", "missing");
const staleBy = fc.integer({ min: 1, max: 5 });

const triage = fc
  .record(
    {
      status: fc.constantFrom(...STATUSES),
      priority: fc.constantFrom(...SELECTABLE_PRIORITIES),
      anchor: fc.constantFrom(0.1, 0.5, 0.9).map(anchorAt),
    },
    { requiredKeys: [] },
  )
  .filter((t) => t.status !== undefined || t.priority !== undefined || t.anchor !== undefined)
  .map((t) => ({ kind: "triage" as const, ...t }));

export const revisionOp: fc.Arbitrary<RevisionOp> = fc.oneof(
  fc.record({
    kind: fc.constant("feedbackEdit" as const),
    version: versionChoice,
    staleBy,
    title: contentText,
    body: contentText,
    category: fc.constantFrom(...CATEGORIES),
  }),
  fc.constant({ kind: "feedbackNoop" as const }),
  triage,
  fc.record({ kind: fc.constant("replyCreate" as const), body: contentText }),
  fc.record({
    kind: fc.constant("replyEdit" as const),
    replyIndex: fc.nat({ max: 4 }),
    version: versionChoice,
    staleBy,
    body: contentText,
  }),
  fc.record({ kind: fc.constant("replyNoop" as const), replyIndex: fc.nat({ max: 4 }) }),
);

export const revisionOps = fc.array(revisionOp, { minLength: 1, maxLength: 25 });

/**
 * A stale `expectedVersion` for an item at `current`: a lower version when one exists and
 * `staleBy` is odd, otherwise a higher one. Never equal to `current`, always at least 1.
 */
export function staleVersion(current: number, staleBy: number): number {
  if (current > 1 && staleBy % 2 === 1) return Math.max(1, current - staleBy);
  return current + staleBy;
}
