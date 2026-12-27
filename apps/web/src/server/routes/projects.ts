// Project routes (design "Route handlers"; Req 5.1 to 5.8, 5.10). The files under
// `app/api/projects/` export these with the Prisma repository; tests build them with in-memory
// dependencies.
//
// None of these are Widget routes, so only the Session authenticates them, and only for requests
// without `Origin` or from the Pinpoint_App origin (Req 9.8).
import {
  CreateProjectInput,
  ProjectListQuery,
  ProjectParams,
  UpdateProjectInput,
} from "@pinpoint/shared";
import type { ListResponse } from "@pinpoint/shared";
import { defaultRouteDeps, defineRoute, json, routeLabel } from "../http";
import type { RouteDeps, RouteHandler } from "../http";
import { archiveProject, createProject, listProjects, updateProject } from "../services/projects";
import type { ProjectDTO, ProjectRepo } from "../services/projects";

/** `GET` and `POST /api/projects`. */
export function projectCollectionRoutes(
  repo: ProjectRepo,
  deps: Partial<RouteDeps> = {},
): { GET: RouteHandler; POST: RouteHandler } {
  const logError = deps.logError ?? defaultRouteDeps.logError;

  const GET = defineRoute(
    {
      query: ProjectListQuery,
      handler: async ({ principal, query }) => {
        const items = await listProjects(repo, principal.userId, query.archived === "true");
        return json({ items } satisfies ListResponse<ProjectDTO>);
      },
    },
    deps,
  );

  const POST = defineRoute(
    {
      body: CreateProjectInput,
      handler: async ({ principal, body, requestId, req }) => {
        const created = await createProject(repo, principal.userId, body, (err) =>
          logError(requestId, err, routeLabel(req)),
        );
        return json(created, { status: 201 });
      },
    },
    deps,
  );

  return { GET, POST };
}

/** `PATCH /api/projects/:projectId`: name, Base_URL and Allowed_Origins (Req 5.4, 5.5). */
export function projectSettingsRoute(
  repo: ProjectRepo,
  deps: Partial<RouteDeps> = {},
): RouteHandler {
  return defineRoute(
    {
      op: "project.settings",
      params: ProjectParams,
      body: UpdateProjectInput,
      handler: async ({ params, body, member }) =>
        json(await updateProject(repo, params.projectId, member.role, body)),
    },
    deps,
  );
}

/** `POST /api/projects/:projectId/archive` (Req 5.6). */
export function projectArchiveRoute(
  repo: ProjectRepo,
  deps: Partial<RouteDeps> = {},
): RouteHandler {
  return defineRoute(
    {
      op: "project.archive",
      params: ProjectParams,
      handler: async ({ params, member, now }) =>
        json(await archiveProject(repo, params.projectId, member.role, now)),
    },
    deps,
  );
}
