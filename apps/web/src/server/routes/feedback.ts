// Route definitions for the Feedback endpoints (design "Route handlers"). The files under
// `app/api/projects/[projectId]/` export these with the Prisma repository; tests build them with
// in-memory dependencies.
import { FeedbackListQuery, FeedbackParams, ProjectParams, isContentEdit } from "@pinpoint/shared";
import type {
  FeedbackDTO,
  ItemOperation,
  ListResponse,
  Operation,
  RevisionDTO,
  Role,
} from "@pinpoint/shared";
import type { MemberContext, Principal } from "../guard";
import { defineRoute, json } from "../http";
import type { RouteDeps, RouteHandler } from "../http";
import {
  CreateFeedbackBody,
  PatchFeedbackBody,
  createFeedback,
  deleteFeedback,
  getFeedbackDetail,
  listPageFeedback,
  listProjectFeedback,
  operationForPatch,
  patchFeedback,
} from "../services/feedback";
import type { FeedbackRepo, FeedbackViewer } from "../services/feedback";
import { listFeedbackRevisions } from "../services/revisions";
import type { RevisionRepo } from "../services/revisions";

/** The validated path of a route on one Feedback. */
type FeedbackPath = { projectId: string; feedbackId: string };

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
 * The item guard operation for a `PATCH feedback` body: `feedback.edit` for a Content_Edit
 * (Item_Author only, Req 9.9), `feedback.status` when `status` is present (Member, Req 20.5),
 * `feedback.reattach` for an Anchor (Reviewer, Req 28.5), otherwise `feedback.priority` (Owner,
 * Member or the Item_Author, Req 6.1, 6.2). A Priority sent with an Anchor or Status is checked
 * again against `feedback.priority` by `patchFeedback`.
 */
export function itemOperationForPatch(body: PatchFeedbackBody): ItemOperation | Operation {
  if (isContentEdit(body)) return "feedback.edit";
  const op = operationForPatch(body);
  return op === "feedback.view" ? "feedback.priority" : op;
}

/**
 * `GET /api/projects/:projectId/feedback/:feedbackId`: author name and Reply count (Req 17.5);
 * an Owner also reads a Deleted_Item, with its deleted timestamp and deleting User (Req 15.6).
 * `PATCH`: a triage patch (Status, Priority, Anchor; Req 6, 20, 28.5, 28.8) or a Content_Edit
 * (Req 9.7 to 9.11), with the operation from `itemOperationForPatch`.
 * `DELETE`: soft delete by the Item_Author or an Owner, 204 (Req 13.3 to 13.5).
 * Every write is rejected with 409 on an archived Project (Req 13.11), and a Deleted_Item is the
 * Not_Found_Response for every write.
 */
export function feedbackItemRoutes(
  repo: FeedbackRepo,
  deps: Partial<RouteDeps> = {},
): { GET: RouteHandler; PATCH: RouteHandler; DELETE: RouteHandler } {
  const GET = defineRoute(
    {
      widget: true,
      params: FeedbackParams,
      // A missing Feedback, one in another Project, or a Deleted_Item for anyone but an Owner is
      // the Not_Found_Response (Req 6.7, 13.6, 15.6).
      item: ({ params }: { params: FeedbackPath }) => ({
        kind: "feedback" as const,
        ids: { feedbackId: params.feedbackId },
        op: "feedback.view" as const,
        ownerReadsDeleted: true,
      }),
      handler: async ({ params, principal, item }) =>
        json(
          await getFeedbackDetail(
            repo,
            params.projectId,
            params.feedbackId,
            viewerOf(principal, item),
            { includeDeleted: item.role === "Owner" },
          ),
        ),
    },
    deps,
  );

  const PATCH = defineRoute(
    {
      widget: true,
      rateLimit: true,
      params: FeedbackParams,
      // `area` and `group` are checked by `patchFeedback`, so they fail with `invalid_area` and
      // `invalid_group` as on creation (annotation-tools design, "API errors added").
      body: PatchFeedbackBody,
      item: ({ params, body }: { params: FeedbackPath; body: PatchFeedbackBody }) => ({
        kind: "feedback" as const,
        ids: { feedbackId: params.feedbackId },
        op: itemOperationForPatch(body),
        write: true,
      }),
      // The service re-checks the author-aware rules against the stored Feedback, which covers a
      // Priority sent together with a Status or Anchor (Req 6.1, 6.2, 9.9, 13.11).
      handler: async ({ params, body, now, principal, item }) =>
        json(
          await patchFeedback(repo, params.projectId, params.feedbackId, body, now, {
            userId: principal.userId,
            role: item.role,
            archived: item.archived,
          }),
        ),
    },
    deps,
  );

  const DELETE = defineRoute(
    {
      widget: true,
      rateLimit: true,
      params: FeedbackParams,
      item: ({ params }: { params: FeedbackPath }) => ({
        kind: "feedback" as const,
        ids: { feedbackId: params.feedbackId },
        op: "feedback.delete" as const,
        write: true,
      }),
      handler: async ({ params, now, principal, item }) => {
        await deleteFeedback(
          repo,
          params.projectId,
          params.feedbackId,
          { userId: principal.userId, archived: item.archived },
          now,
        );
        return new Response(null, { status: 204 });
      },
    },
    deps,
  );

  return { GET, PATCH, DELETE };
}

/**
 * `GET /api/projects/:projectId/feedback/:feedbackId/history`: the Revision_History, oldest
 * first, for the Item_Author or an Owner (Req 12.3, 12.5, 12.12). An Owner also reads the history
 * of a Deleted_Item (Req 12.6, 15.6).
 */
export function feedbackHistoryRoute(
  repo: RevisionRepo,
  deps: Partial<RouteDeps> = {},
): RouteHandler {
  return defineRoute(
    {
      widget: true,
      params: FeedbackParams,
      item: ({ params }: { params: FeedbackPath }) => ({
        kind: "feedback" as const,
        ids: { feedbackId: params.feedbackId },
        op: "feedback.history" as const,
        ownerReadsDeleted: true,
      }),
      handler: async ({ params }) => {
        const items = await listFeedbackRevisions(repo, params.feedbackId);
        return json({ items } satisfies ListResponse<RevisionDTO>);
      },
    },
    deps,
  );
}

/** `GET /api/projects/:projectId/me`: the caller's current Role and User ID, for control visibility. */
export function meRoute(deps: Partial<RouteDeps> = {}): RouteHandler {
  return defineRoute(
    {
      widget: true,
      op: "feedback.view",
      params: ProjectParams,
      // `userId` lets the Widget decide Item_Author controls with `canOnItem` (Req 16.5).
      handler: ({ member, principal }) =>
        json({ role: member.role, userId: principal.userId } satisfies {
          role: Role;
          userId: string;
        }),
    },
    deps,
  );
}
