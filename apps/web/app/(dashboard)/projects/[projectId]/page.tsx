// Project overview (design "Dashboard and Review_Workspace pages"; Req 24.3, 24.7, 24.8). The
// counts are read per request and include Unlocated_Feedback; the total equals the sum of the
// Status counts. The Urgent_Section (Req 8) sits under the counts.
import { STATUSES, can } from "@pinpoint/shared";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";

import { Text } from "@/components/text";
import { CategoryBadge, StatusBadge } from "@/components/ui-state";
import { PriorityBadge } from "@/components/ui-state/badges";
import { Button } from "@/components/ui/button";
import { formatTimestamp, threadHref } from "@/lib/feedback-query";
import { getProjectContext } from "@/server/project-context";
import {
  URGENT_LIMIT,
  loadStatusCounts,
  loadUrgent,
  prismaDashboardRepo,
} from "@/server/services/dashboard";

type Props = { params: Promise<{ projectId: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { project } = await getProjectContext((await params).projectId);
  return { title: `${project.name} · Pinpoint` };
}

export default async function ProjectOverviewPage({ params }: Props) {
  await connection();
  const { project, role } = await getProjectContext((await params).projectId);
  // Both are read per request (Req 24.8, 8.6).
  const [counts, urgent] = await Promise.all([
    loadStatusCounts(prismaDashboardRepo, project.id),
    loadUrgent(prismaDashboardRepo, project.id),
  ]);
  const base = `/projects/${project.id}`;
  const urgentListHref = `${base}/feedback?${new URLSearchParams({ priority: "Urgent" })}`;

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

      {/* Urgent_Section (Req 8.1–8.5): Urgent Visible_Feedback with Status Open or In progress. */}
      <section aria-labelledby="urgent-feedback" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="urgent-feedback" className="flex items-center gap-2 text-lg font-semibold">
            <PriorityBadge priority="Urgent" />
            <span>Urgent unresolved feedback</span>
          </h2>
          <p className="text-sm text-muted-foreground" data-testid="urgent-total">
            {`Total: ${urgent.total}`}
          </p>
        </div>
        {urgent.items.length === 0 ? (
          <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
            There is no urgent unresolved feedback.
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {urgent.items.map((item) => (
              <li key={item.id} className="flex flex-col gap-1 rounded-lg border p-3">
                <Link
                  href={threadHref(project.id, item.id)}
                  className="break-words font-medium underline-offset-4 hover:underline"
                >
                  <Text value={item.title} />
                </Link>
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <StatusBadge status={item.status} />
                  <CategoryBadge category={item.category} />
                </div>
                <p className="break-all text-sm text-muted-foreground">{item.pageUrl}</p>
                <p className="text-sm text-muted-foreground">
                  <Text value={item.authorName} />
                  {" · "}
                  <time dateTime={item.createdAt.toISOString()}>
                    {formatTimestamp(item.createdAt.toISOString())}
                  </time>
                </p>
              </li>
            ))}
          </ul>
        )}
        {urgent.total > URGENT_LIMIT ? (
          <Link href={urgentListHref} className="text-sm font-medium underline underline-offset-4">
            {`View all ${urgent.total} urgent feedback`}
          </Link>
        ) : null}
      </section>
    </section>
  );
}
