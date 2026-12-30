// Dashboard Feedback thread (Req 19.1, 20.6, 24.5). The Feedback and its Replies are read on the
// server per request; the client view then polls every 30 seconds while the tab is visible.
import type { Metadata } from "next";
import { ThreadView } from "@/components/feedback/thread-view";
import { loadThread } from "@/server/dashboard-feedback";
import { getProjectContext } from "@/server/project-context";

export const metadata: Metadata = { title: "Feedback thread · Pinpoint" };

export default async function FeedbackThreadPage({
  params,
}: {
  params: Promise<{ projectId: string; feedbackId: string }>;
}) {
  const { projectId, feedbackId } = await params;
  const { user, role } = await getProjectContext(projectId);
  const { feedback, replies } = await loadThread(projectId, feedbackId, {
    userId: user.id,
    role,
  });
  return (
    <ThreadView
      key={feedback.id}
      projectId={projectId}
      role={role}
      userId={user.id}
      initialFeedback={feedback}
      initialReplies={replies}
    />
  );
}
