// Membership check for every route under `/projects/[projectId]` (design "Dashboard and
// Review_Workspace pages"; Req 24.7). A non-member and an unknown Project ID get the same 404
// page. Pages render in parallel with this layout, so each page also calls `getProjectContext`;
// React `cache` shares the reads.
import type { ReactNode } from "react";

import { getProjectContext } from "@/server/project-context";

export default async function ProjectLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  await getProjectContext(projectId);
  return children;
}
