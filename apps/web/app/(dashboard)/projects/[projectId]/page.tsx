// Project overview (design "Dashboard and Review_Workspace pages"; Req 24.3, 24.7, 24.8). The
// counts are read per request and include Unlocated_Feedback; the total equals the sum of the
// Status counts.
import { STATUSES, can } from "@pinpoint/shared";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";

import { Text } from "@/components/text";
import { StatusBadge } from "@/components/ui-state";
import { Button } from "@/components/ui/button";
import { getProjectContext } from "@/server/project-context";
import { loadStatusCounts, prismaDashboardRepo } from "@/server/services/dashboard";

type Props = { params: Promise<{ projectId: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { project } = await getProjectContext((await params).projectId);
  return { title: `${project.name} · Pinpoint` };
}

export default async function ProjectOverviewPage({ params }: Props) {
  await connection();
  const { project, role } = await getProjectContext((await params).projectId);
  const counts = await loadStatusCounts(prismaDashboardRepo, project.id);
  const base = `/projects/${project.id}`;

  return (
    <section className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <Text as="h1" value={project.name} className="break-words text-2xl font-semibold" />
        <p className="break-all text-sm text-muted-foreground">{project.baseUrl}</p>
        <p className="text-sm text-muted-foreground">{`Your role: ${role}`}</p>
        {project.archivedAt === null ? null : (
          <p className="text-sm font-medium">This project is archived and read-only.</p>
        )}
      </div>

      <nav aria-label="Project" className="flex flex-wrap gap-2">
        <Button asChild>
          <Link href={`${base}/feedback`}>View feedback</Link>
        </Button>
        <Button asChild variant="outline">
          <Link href={`${base}/review`}>Open review workspace</Link>
        </Button>
        {can(role, "project.settings") ? (
          <Button asChild variant="outline">
            <Link href={`${base}/settings`}>Settings</Link>
          </Button>
        ) : null}
      </nav>

      <section aria-labelledby="feedback-counts" className="flex flex-col gap-3">
        <h2 id="feedback-counts" className="text-lg font-semibold">
          Feedback
        </h2>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-lg border p-4">
            <dt className="text-sm text-muted-foreground">Total</dt>
            <dd className="text-2xl font-semibold">{counts.total}</dd>
          </div>
          {STATUSES.map((status) => (
            <div key={status} className="rounded-lg border p-4">
              <dt>
                <StatusBadge status={status} />
              </dt>
              <dd className="text-2xl font-semibold">{counts.byStatus[status]}</dd>
            </div>
          ))}
        </dl>
      </section>
    </section>
  );
}
