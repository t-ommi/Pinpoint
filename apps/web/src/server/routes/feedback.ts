// Route definitions for the Feedback endpoints (design "Route handlers"). The files under
// `app/api/projects/[projectId]/` export these with the Prisma repository; tests build them with
// in-memory dependencies.
import { FeedbackListQuery, FeedbackParams, ProjectParams } from "@pinpoint/shared";
import type { FeedbackDTO, ListResponse, Role } from "@pinpoint/shared";
import { defineRoute, json } from "../http";
import type { RouteDeps, RouteHandler } from "../http";
import {
  CreateFeedbackBody,
  createFeedback,
  getFeedbackDetail,
  listPageFeedback,
  listProjectFeedback,
} from "../services/feedback";
import type { FeedbackRepo } from "../services/feedback";

export type FeedbackRouteOptions = {
  /** Secret for list cursors. Defaults to `AUTH_SECRET`; tests pass a fixed value. */
  cursorSecret?: () => string;
};

/** `GET` and `POST /api/projects/:projectId/feedback`. */
export function feedbackCollectionRoutes(
  repo: FeedbackRepo,
  deps: Partial<RouteDeps> = {},
  options: FeedbackRouteOptions = {},
): { GET: RouteHandler; POST: RouteHandler } {
  const GET = defineRoute(
    {
      widget: true,
      op: "feedback.view",
      params: ProjectParams,
      query: FeedbackListQuery,
      handler: async ({ params, query }) => {
        // `pageUrl` mode: one Page's Feedback, oldest first (Req 17.3, 17.7). The list-mode
        // filters and cursor do not apply to it.
        if (query.pageUrl !== undefined) {
          const items = await listPageFeedback(repo, params.projectId, query.pageUrl);
          return json({ items } satisfies ListResponse<FeedbackDTO>);
        }
        // List mode: every Page of the Project, filtered and paginated (Req 17.4, 21.1).
        const { pageUrl: _pageUrl, ...request } = query;
        const page = await listProjectFeedback(
          repo,
          params.projectId,
          request,
          options.cursorSecret ? { secret: options.cursorSecret() } : {},
        );
        return json(page satisfies ListResponse<FeedbackDTO>);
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

/** `GET /api/projects/:projectId/feedback/:feedbackId`: author name and Reply count (Req 17.5). */
export function feedbackItemRoutes(
  repo: FeedbackRepo,
  deps: Partial<RouteDeps> = {},
): { GET: RouteHandler } {
  const GET = defineRoute(
    {
      widget: true,
      op: "feedback.view",
      params: FeedbackParams,
      // A missing Feedback, or one in another Project, is the Not_Found_Response (Req 6.7).
      resource: (params) => ({ kind: "feedback", id: params.feedbackId }),
      handler: async ({ params }) =>
        json(await getFeedbackDetail(repo, params.projectId, params.feedbackId)),
    },
    deps,
  );
  return { GET };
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
