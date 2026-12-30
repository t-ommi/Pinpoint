// Dashboard feedback page (design "Dashboard and Review_Workspace pages"; Req 21.3, 21.6, 21.7,
// 24.4, 24.8). Filters come from the URL query string, and the list is read from the database on
// every request. A filter change in the client calls `router.replace`, which renders this page
// again with the new `searchParams`.
import type { Metadata } from "next";
import Link from "next/link";
import { BackButton } from "@/components/back-button";
import { FeedbackBrowser } from "@/components/feedback/feedback-browser";
import { filtersToQuery, queryToFilters } from "@/lib/feedback-query";
import { loadFeedbackList, loadFilterOptions } from "@/server/dashboard-feedback";
import { getProjectContext } from "@/server/project-context";

export const metadata: Metadata = { title: "Feedback · Pinpoint" };

export default async function FeedbackPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { projectId } = await params;
  const { user, role } = await getProjectContext(projectId);
  const filters = queryToFilters(await searchParams);
  const query = filtersToQuery(filters);
  const [initial, options] = await Promise.all([
    loadFeedbackList(projectId, filters, { userId: user.id, role }),
    loadFilterOptions(projectId),
  ]);
  return (
    <section className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        <BackButton href={`/projects/${projectId}`}>Back to project</BackButton>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl font-semibold">Feedback</h1>
          {role === "Owner" && (
            <Link
              href={`/projects/${projectId}/feedback/deleted`}
              className="text-sm underline underline-offset-4"
            >
              Deleted feedback
            </Link>
          )}
        </div>
      </div>
      {/* A new key per filter set resets the loaded pages when the filters change. */}
      <FeedbackBrowser
        key={query}
        projectId={projectId}
        role={role}
        filters={filters}
        initial={initial}
        authors={options.authors}
        pages={options.pages}
      />
    </section>
  );
}
