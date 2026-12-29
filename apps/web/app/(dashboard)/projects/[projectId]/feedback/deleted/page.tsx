// Deleted_View (Req 15.3 to 15.8). Owner only: the first page of Deleted_Items is read on the
// server per request. A Member or Reviewer sees a notice and no Deleted_Item (Req 15.5).
import type { Metadata } from "next";
import { BackButton } from "@/components/back-button";
import { DeletedList } from "@/components/feedback/deleted-list";
import { getProjectContext } from "@/server/project-context";
import { listDeleted, prismaDeletedRepo } from "@/server/services/deleted";

export const metadata: Metadata = { title: "Deleted feedback · Pinpoint" };

export default async function DeletedPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { role } = await getProjectContext(projectId);
  const initial =
    role === "Owner" ? await listDeleted(prismaDeletedRepo, projectId, undefined) : null;
  return (
    <section className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        <BackButton href={`/projects/${projectId}/feedback`}>Back to Feedback</BackButton>
        <h1 className="text-2xl font-semibold">Deleted feedback</h1>
      </div>
      {initial === null ? (
        <p role="note" className="text-sm text-muted-foreground">
          Only Owners can view deleted items.
        </p>
      ) : (
        <DeletedList projectId={projectId} initial={initial} />
      )}
    </section>
  );
}
