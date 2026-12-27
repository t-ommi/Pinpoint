// Server-side data for the Dashboard feedback page and thread view (design "Dashboard and
// Review_Workspace pages"; Req 19.1, 21.7, 24.4, 24.8). Every read happens per request. Callers
// check Membership first with `getProjectContext` and pass the Session User and Role as the
// DTO viewer, which decides `canEditMarkup` (annotation-tools Req 17.1).
import type { FeedbackDTO, ListResponse, ReplyDTO } from "@pinpoint/shared";
import { UuidSchema } from "@pinpoint/shared";
import { notFound } from "next/navigation";
import type { FeedbackFilters } from "@/lib/feedback-query";
import { appDb } from "./db-source";
import { NotFound } from "./errors";
import { getFeedbackDetail, listProjectFeedback, prismaFeedbackRepo } from "./services/feedback";
import type { FeedbackViewer } from "./services/feedback";
import { listReplies, prismaReplyRepo } from "./services/replies";

/**
 * The first page of the Project's Feedback for `filters`. A `pageId` that names no Page of the
 * Project matches nothing, so it gives an empty list.
 */
export async function loadFeedbackList(
  projectId: string,
  filters: FeedbackFilters,
  viewer: FeedbackViewer,
): Promise<ListResponse<FeedbackDTO>> {
  try {
    return await listProjectFeedback(prismaFeedbackRepo, projectId, filters, viewer);
  } catch (error) {
    if (error instanceof NotFound) return { items: [] };
    throw error;
  }
}

export type FilterOption = { id: string; label: string };
export type FeedbackFilterOptions = { authors: FilterOption[]; pages: FilterOption[] };

/** Choices for the author and Page filters: Feedback authors and Pages of the Project. */
export async function loadFilterOptions(projectId: string): Promise<FeedbackFilterOptions> {
  const prisma = await appDb();
  const [authors, pages] = await Promise.all([
    prisma.user.findMany({
      where: { feedback: { some: { page: { projectId } } } },
      select: { id: true, name: true },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    }),
    prisma.page.findMany({
      where: { projectId },
      select: { id: true, canonicalUrl: true },
      orderBy: { canonicalUrl: "asc" },
    }),
  ]);
  return {
    authors: authors.map((a) => ({ id: a.id, label: a.name })),
    pages: pages.map((p) => ({ id: p.id, label: p.canonicalUrl })),
  };
}

/** The Feedback with its Replies in thread order, or the 404 page (Req 19.1, 6.7). */
export async function loadThread(
  projectId: string,
  feedbackId: string,
  viewer: FeedbackViewer,
): Promise<{ feedback: FeedbackDTO; replies: ReplyDTO[] }> {
  if (!UuidSchema.safeParse(feedbackId).success) notFound();
  try {
    const feedback = await getFeedbackDetail(prismaFeedbackRepo, projectId, feedbackId, viewer);
    const replies = await listReplies(prismaReplyRepo, feedbackId);
    return { feedback, replies };
  } catch (error) {
    if (error instanceof NotFound) notFound();
    throw error;
  }
}
