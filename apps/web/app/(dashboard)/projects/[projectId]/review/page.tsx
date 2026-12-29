// Review_Workspace route (Req 24.5, 25.1, 25.7). `getProjectContext` gives a non-member the same
// 404 as an unknown Project, so no iframe is rendered for them. The `page` query value is used as
// the first iframe `src` only when it is on an origin the Project allows.
import { UuidSchema } from "@pinpoint/shared";
import type { Metadata } from "next";
import { REVIEW_PAGE_PARAM, REVIEW_THREAD_PARAM } from "@/lib/feedback-query";
import { RECREATE_PARAM, initialFrameUrl } from "@/lib/review-workspace";
import { getProjectContext } from "@/server/project-context";
import { ReviewWorkspace } from "./review-workspace";

export const metadata: Metadata = { title: "Review workspace · Pinpoint" };

type SearchParams = Record<string, string | string[] | undefined>;

const single = (value: string | string[] | undefined): string | null =>
  typeof value === "string" ? value : null;

export default async function ReviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const { projectId } = await params;
  const { project, role, user } = await getProjectContext(projectId);
  const query = await searchParams;
  const initialUrl = initialFrameUrl(
    single(query[REVIEW_PAGE_PARAM]),
    project.baseUrl,
    project.allowedOrigins,
  );
  const thread = UuidSchema.safeParse(single(query[REVIEW_THREAD_PARAM]));
  return (
    <ReviewWorkspace
      projectId={project.id}
      projectName={project.name}
      baseUrl={project.baseUrl}
      allowedOrigins={project.allowedOrigins}
      role={role}
      userId={user.id}
      initialUrl={initialUrl}
      initialThreadId={thread.success ? thread.data : null}
      initialRecreate={single(query[RECREATE_PARAM])}
    />
  );
}
