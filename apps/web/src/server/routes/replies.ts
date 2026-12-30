// Route definitions for `GET` and `POST /api/projects/:projectId/feedback/:feedbackId/replies`
// (design "Route handlers"; Req 6.9, 19.2 to 19.4). The route file under `app/api` exports these
// with the Prisma repository; tests build them with in-memory dependencies.
//
// Both routes name the Feedback as the resource, so a Feedback of another Project gives the
// Not_Found_Response (Req 6.7). `reply.create` is rejected with 409 on an archived Project.
import {
  CreateReplyInput,
  EditReplyInput,
  FeedbackParams,
  ReplyItemParams,
} from "@pinpoint/shared";
import type { ListResponse, ReplyDTO, RevisionDTO } from "@pinpoint/shared";
import { VersionConflict } from "../errors";
import { defineRoute, json } from "../http";
import type { RouteDeps, RouteHandler } from "../http";
import { createReply, deleteReply, editReply, listReplies } from "../services/replies";
import type { ReplyRepo } from "../services/replies";
import { listReplyRevisions } from "../services/revisions";
import type { RevisionRepo } from "../services/revisions";

/** The validated path of a route on one Reply. */
type ReplyPath = { projectId: string; feedbackId: string; replyId: string };

const replyIds = (params: ReplyPath) => ({
  feedbackId: params.feedbackId,
  replyId: params.replyId,
});

export function replyRoutes(
  repo: ReplyRepo,
  deps: Partial<RouteDeps> = {},
): { GET: RouteHandler; POST: RouteHandler } {
  const GET = defineRoute(
    {
      widget: true,
      op: "reply.view",
      params: FeedbackParams,
      resource: (params) => ({ kind: "feedback", id: params.feedbackId }),
      handler: async ({ params }) => {
        const items = await listReplies(repo, params.feedbackId);
        return json({ items } satisfies ListResponse<ReplyDTO>);
      },
    },
    deps,
  );

  const POST = defineRoute(
    {
      widget: true,
      op: "reply.create",
      rateLimit: true,
      params: FeedbackParams,
      resource: (params) => ({ kind: "feedback", id: params.feedbackId }),
      body: CreateReplyInput,
      handler: async ({ params, body, principal, now }) => {
        const created = await createReply(
          repo,
          { userId: principal.userId },
          params.feedbackId,
          body,
          now,
        );
        return json(created, { status: 201 });
      },
    },
    deps,
  );

  return { GET, POST };
}

/**
 * `PATCH /api/projects/:projectId/feedback/:feedbackId/replies/:replyId`: a Content_Edit by the
 * Item_Author (Req 10.5, 10.7); an unchanged body returns the Reply as stored, and a stale
 * `expectedVersion` gives 409 `version_conflict` with the current Reply (Req 10.8).
 * `DELETE`: soft delete by the Item_Author or an Owner, 204 (Req 14.3 to 14.5).
 * Both are rejected with 409 on an archived Project (Req 10.10, 14.9), and a Deleted_Item, or a
 * Reply of a deleted Feedback, is the Not_Found_Response.
 */
export function replyItemRoutes(
  repo: ReplyRepo,
  deps: Partial<RouteDeps> = {},
): { PATCH: RouteHandler; DELETE: RouteHandler } {
  const PATCH = defineRoute(
    {
      widget: true,
      rateLimit: true,
      params: ReplyItemParams,
      body: EditReplyInput,
      item: ({ params }: { params: ReplyPath }) => ({
        kind: "reply" as const,
        ids: replyIds(params),
        op: "reply.edit" as const,
        write: true,
      }),
      handler: async ({ params, body, now, principal, item }) => {
        const result = await editReply(
          repo,
          { userId: principal.userId, archived: item.archived },
          params.feedbackId,
          params.replyId,
          body,
          now,
        );
        if (result.kind === "conflict") throw new VersionConflict(result.current);
        return json(result.reply satisfies ReplyDTO);
      },
    },
    deps,
  );

  const DELETE = defineRoute(
    {
      widget: true,
      rateLimit: true,
      params: ReplyItemParams,
      item: ({ params }: { params: ReplyPath }) => ({
        kind: "reply" as const,
        ids: replyIds(params),
        op: "reply.delete" as const,
        write: true,
      }),
      handler: async ({ params, now, principal, item }) => {
        await deleteReply(
          repo,
          { userId: principal.userId, archived: item.archived },
          params.feedbackId,
          params.replyId,
          now,
        );
        return new Response(null, { status: 204 });
      },
    },
    deps,
  );

  return { PATCH, DELETE };
}

/**
 * `GET /api/projects/:projectId/feedback/:feedbackId/replies/:replyId/history`: the Reply's
 * Revision_History, oldest first, for the Item_Author or an Owner (Req 12.4, 12.5). An Owner also
 * reads the history of a Deleted_Item (Req 12.6, 15.6).
 */
export function replyHistoryRoute(repo: RevisionRepo, deps: Partial<RouteDeps> = {}): RouteHandler {
  return defineRoute(
    {
      widget: true,
      params: ReplyItemParams,
      item: ({ params }: { params: ReplyPath }) => ({
        kind: "reply" as const,
        ids: replyIds(params),
        op: "reply.history" as const,
        ownerReadsDeleted: true,
      }),
      handler: async ({ params }) => {
        const items = await listReplyRevisions(repo, params.replyId);
        return json({ items } satisfies ListResponse<RevisionDTO>);
      },
    },
    deps,
  );
}
