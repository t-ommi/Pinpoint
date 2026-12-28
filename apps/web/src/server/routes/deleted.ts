// Route definition for the Deleted_View list (design "API routes"; Req 15.1, 15.2). The route
// file `app/api/projects/[projectId]/deleted/route.ts` exports it with the Prisma repository;
// tests build it with in-memory dependencies.
//
// This is not a Widget route: it accepts only the Session, from the Pinpoint_App origin or
// without `Origin`. `deleted.view` needs an Owner, so a non-member gets the Not_Found_Response
// and a Member or Reviewer gets 403 before any Deleted_Item is read (Req 15.2).
import { DeletedListQuery, ProjectParams } from "@pinpoint/shared";
import type { DeletedItemDTO, ListResponse } from "@pinpoint/shared";
import { defineRoute, json } from "../http";
import type { RouteDeps, RouteHandler } from "../http";
import { listDeleted } from "../services/deleted";
import type { DeletedRepo } from "../services/deleted";

export type DeletedRouteOptions = {
  /** Secret for list cursors. Defaults to `AUTH_SECRET`; tests pass a fixed value. */
  cursorSecret?: () => string;
};

/** `GET /api/projects/:projectId/deleted`. */
export function deletedRoutes(
  repo: DeletedRepo,
  deps: Partial<RouteDeps> = {},
  options: DeletedRouteOptions = {},
): { GET: RouteHandler } {
  const GET = defineRoute(
    {
      op: "deleted.view",
      params: ProjectParams,
      query: DeletedListQuery,
      handler: async ({ params, query }) => {
        const page = await listDeleted(
          repo,
          params.projectId,
          query.cursor,
          options.cursorSecret ? { secret: options.cursorSecret() } : {},
        );
        return json(page satisfies ListResponse<DeletedItemDTO>);
      },
    },
    deps,
  );
  return { GET };
}
