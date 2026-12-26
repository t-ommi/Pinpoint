// Project context for pages under `/projects/[projectId]` (design "Dashboard and Review_Workspace
// pages"; Req 24.7).
//
// The `[projectId]` layout and every page below it call `getProjectContext`. Layouts and pages
// render in parallel, so each page calls it too instead of relying on the layout; React `cache`
// makes them share one Membership read and one Project read per request.
//
// A non-member, an unknown Project ID and a malformed ID all get `notFound()`, so the 404 page
// is the same in every case and shows no Project data.
import type { Role } from "@pinpoint/shared";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { REQUEST_PATH_HEADER, loginPathFor } from "@/lib/auth-paths";
import { getCurrentUser } from "./auth";
import type { AuthUser } from "./auth-core";
import { NotFound } from "./errors";
import { requireMember } from "./guard";
import { prismaDashboardRepo } from "./services/dashboard";
import { toProjectDTO } from "./services/projects";
import type { ProjectDTO } from "./services/projects";

export type ProjectContext = {
  user: AuthUser;
  project: ProjectDTO;
  /** The User's current Role in the Project. */
  role: Role;
};

/**
 * The signed-in User, the Project and the User's Role. Redirects to `/login` without a valid
 * Session and calls `notFound()` unless the User is a Member_Of_Project (Req 24.7).
 */
export const getProjectContext = cache(async (projectId: string): Promise<ProjectContext> => {
  const user = await getCurrentUser();
  if (user === null) redirect(loginPathFor((await headers()).get(REQUEST_PATH_HEADER)));

  let role: Role;
  try {
    ({ role } = await requireMember({ userId: user.id, via: "session" }, projectId, "Reviewer"));
  } catch (err) {
    if (err instanceof NotFound) notFound();
    throw err;
  }
  const row = await prismaDashboardRepo.findProject(projectId);
  if (row === null) notFound();
  return { user, project: toProjectDTO(row, role), role };
});
