// Project settings page (Req 5.4 to 5.6, 5.9, 22.2, 22.9, 23.1). Settings, invites, memberships
// and archiving are Owner-only (Req 6.3). A Member or Reviewer sees a short notice and no
// controls (Req 6.14); the API also rejects their requests with 403. Non-members get the 404
// from getProjectContext.
import { can } from "@pinpoint/shared";
import type { Metadata } from "next";

import { BackButton } from "@/components/back-button";
import { getEnv } from "@/server/env";
import { getProjectContext } from "@/server/project-context";

import { ArchiveSection } from "./archive-section";
import { InvitesSection } from "./invites-section";
import { MembersSection } from "./members-section";
import { SettingsForm } from "./settings-form";
import { widgetSnippet } from "./settings-logic";
import { WidgetSnippet } from "./widget-snippet";

export const metadata: Metadata = { title: "Project settings · Pinpoint" };

export default async function ProjectSettingsPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  const { user, project, role } = await getProjectContext(projectId);

  const back = <BackButton href={`/projects/${projectId}`}>Back to project</BackButton>;

  if (!can(role, "project.settings")) {
    return (
      <section className="flex flex-col gap-2">
        {back}
        <h1 className="text-2xl font-semibold">Project settings</h1>
        <p className="text-muted-foreground">
          Only Owners of this project can manage its settings.
        </p>
      </section>
    );
  }

  return (
    <section className="flex max-w-3xl flex-col gap-10">
      <div className="flex flex-col gap-3">
        {back}
        <h1 className="text-2xl font-semibold">Project settings</h1>
      </div>
      <SettingsForm
        projectId={project.id}
        initial={{
          name: project.name,
          baseUrl: project.baseUrl,
          allowedOrigins: project.allowedOrigins,
        }}
      />
      <WidgetSnippet snippet={widgetSnippet(getEnv().APP_URL, project.id)} />
      {can(role, "membership.list") ? (
        <MembersSection projectId={project.id} role={role} currentUserId={user.id} />
      ) : null}
      <InvitesSection projectId={project.id} role={role} />
      {can(role, "project.archive") ? (
        <ArchiveSection projectId={project.id} initialArchivedAt={project.archivedAt} />
      ) : null}
    </section>
  );
}
