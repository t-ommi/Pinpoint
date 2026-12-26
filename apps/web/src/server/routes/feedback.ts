// Route definitions for the first Feedback endpoints (design "Route handlers"). The files under
// `app/api/projects/[projectId]/` export these with the Prisma repository; tests build them with
// in-memory dependencies.
import { FeedbackListQuery, ProjectParams } from "@pinpoint/shared";
import type { FeedbackDTO, ListResponse, Role } from "@pinpoint/shared";
import { ValidationFailed } from "../errors";
import { defineRoute, json } from "../http";
import type { RouteDeps, RouteHandler } from "../http";
import { CreateFeedbackBody, createFeedback, listPageFeedback } from "../services/feedback";
import type { FeedbackRepo } from "../services/feedback";

/** `GET` and `POST /api/projects/:projectId/feedback`. */
export function feedbackCollectionRoutes(
  repo: FeedbackRepo,
  deps: Partial<RouteDeps> = {},
): { GET: RouteHandler; POST: RouteHandler } {
  const GET = defineRoute(
    {
      widget: true,
      op: "feedback.view",
      params: ProjectParams,
      query: FeedbackListQuery,
      handler: async ({ params, query }) => {
        // List mode without `pageUrl` (filters and cursor, Req 17.4) arrives with task 12.1.
        if (query.pageUrl === undefined) throw new ValidationFailed(["pageUrl"]);
        const items = await listPageFeedback(repo, params.projectId, query.pageUrl);
        return json({ items } satisfies ListResponse<FeedbackDTO>);
      },
    },
    deps,
  );

  const POST = defineRoute(
    {
      widget: true,
      op: "feedback.create",
      params: ProjectParams,
      body: CreateFeedbackBody,
      handler: async ({ params, body, principal }) => {
        const created = await createFeedback(
          repo,
          { userId: principal.userId, projectId: params.projectId },
          body,
        );
        return json(created, { status: 201 });
      },
    },
    deps,
  );

  return { GET, POST };
}

/** `GET /api/projects/:projectId/me`: the caller's current Role, for control visibility. */
export function meRoute(deps: Partial<RouteDeps> = {}): RouteHandler {
  return defineRoute(
    {
      widget: true,
      op: "feedback.view",
      params: ProjectParams,
      handler: ({ member }) => json({ role: member.role } satisfies { role: Role }),
    },
    deps,
  );
}
