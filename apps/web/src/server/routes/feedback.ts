// Route definitions for the Feedback endpoints (design "Route handlers"). The files under
// `app/api/projects/[projectId]/` export these with the Prisma repository; tests build them with
// in-memory dependencies.
import { FeedbackListQuery, FeedbackParams, ProjectParams } from "@pinpoint/shared";
import type { FeedbackDTO, ListResponse, Role } from "@pinpoint/shared";
import type { MemberContext, Principal } from "../guard";
import { defineRoute, json } from "../http";
import type { RouteDeps, RouteHandler } from "../http";
import {
  CreateFeedbackBody,
  PatchFeedbackBody,
  createFeedback,
  getFeedbackDetail,
  listPageFeedback,
  listProjectFeedback,
  operationForPatch,
  patchFeedback,
} from "../services/feedback";
import type { FeedbackRepo, FeedbackViewer } from "../services/feedback";

/**
 * The DTO viewer of a guarded request: the principal and its current Membership Role, which
 * decide `canEditMarkup` (annotation-tools Req 17.1, 17.9).
 */
function viewerOf(principal: Principal, member: MemberContext): FeedbackViewer {
  return { userId: principal.userId, role: member.role };
}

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
      handler: async ({ params, query, principal, member }) => {
        const viewer = viewerOf(principal, member);
        // `pageUrl` mode: one Page's Feedback, oldest first (Req 17.3, 17.7). The list-mode
        // filters and cursor do not apply to it.
        if (query.pageUrl !== undefined) {
          const items = await listPageFeedback(repo, params.projectId, query.pageUrl, viewer);
          return json({ items } satisfies ListResponse<FeedbackDTO>);
        }
        // List mode: every Page of the Project, filtered and paginated (Req 17.4, 21.1).
        const { pageUrl: _pageUrl, ...request } = query;
        const page = await listProjectFeedback(
          repo,
          params.projectId,
          request,
          viewer,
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
      rateLimit: true,
      params: ProjectParams,
      body: CreateFeedbackBody,
      handler: async ({ params, body, principal, member }) => {
        const created = await createFeedback(
          repo,
          { ...viewerOf(principal, member), projectId: params.projectId },
          body,
        );
        return json(created, { status: 201 });
      },
    },
    deps,
  );

  return { GET, POST };
}

/**
 * `GET /api/projects/:projectId/feedback/:feedbackId`: author name and Reply count (Req 17.5).
 * `PATCH`: Status change and/or reattach (Req 20, 28.5, 28.8). A body with `status` needs
 * `feedback.status` (Member); an Anchor-only body needs `feedback.reattach` (Reviewer). Both
 * operations are rejected with 409 on an archived Project.
 */
export function feedbackItemRoutes(
  repo: FeedbackRepo,
  deps: Partial<RouteDeps> = {},
): { GET: RouteHandler; PATCH: RouteHandler } {
  const GET = defineRoute(
    {
      widget: true,
      op: "feedback.view",
      params: FeedbackParams,
      // A missing Feedback, or one in another Project, is the Not_Found_Response (Req 6.7).
      resource: (params) => ({ kind: "feedback", id: params.feedbackId }),
      handler: async ({ params, principal, member }) =>
        json(
          await getFeedbackDetail(
            repo,
            params.projectId,
            params.feedbackId,
            viewerOf(principal, member),
          ),
        ),
    },
    deps,
  );

  const PATCH = defineRoute(
    {
      widget: true,
      // Annotated, so `defineRoute` infers the selector type (Member for `status`, Reviewer for
      // an Anchor only; Req 20.5, 28.5).
      op: ({ body }: { body: PatchFeedbackBody }) => operationForPatch(body),
      rateLimit: true,
      params: FeedbackParams,
      // `area` and `group` are checked by `patchFeedback`, so they fail with `invalid_area` and
      // `invalid_group` as on creation (annotation-tools design, "API errors added").
      body: PatchFeedbackBody,
      resource: (params) => ({ kind: "feedback", id: params.feedbackId }),
      handler: async ({ params, body, now, principal, member }) =>
        json(
          await patchFeedback(
            repo,
            params.projectId,
            params.feedbackId,
            body,
            now,
            viewerOf(principal, member),
          ),
        ),
    },
    deps,
  );
  return { GET, PATCH };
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
