// Route definitions for `GET` and `POST /api/projects/:projectId/feedback/:feedbackId/replies`
// (design "Route handlers"; Req 6.9, 19.2 to 19.4). The route file under `app/api` exports these
// with the Prisma repository; tests build them with in-memory dependencies.
//
// Both routes name the Feedback as the resource, so a Feedback of another Project gives the
// Not_Found_Response (Req 6.7). `reply.create` is rejected with 409 on an archived Project.
import { CreateReplyInput, FeedbackParams } from "@pinpoint/shared";
import type { ListResponse, ReplyDTO } from "@pinpoint/shared";
import { defineRoute, json } from "../http";
import type { RouteDeps, RouteHandler } from "../http";
import { createReply, listReplies } from "../services/replies";
import type { ReplyRepo } from "../services/replies";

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
