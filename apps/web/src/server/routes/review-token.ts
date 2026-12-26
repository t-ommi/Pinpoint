// `POST /api/projects/:projectId/review-token` (design "Route handlers"; Req 5.7, 8.1, 8.2).
//
// Session only: the route is not a Widget route, so `defineRoute` never accepts a Bearer token
// here and ignores Session cookies on cross-origin requests (Req 9.8). Any Role may get a token
// (`reviewToken.create` is Reviewer). A non-member gets the Not_Found_Response (Req 8.2), and an
// archived Project gets 409 because the operation is in ARCHIVED_READ_ONLY_OPERATIONS (Req 5.7).
import { ProjectParams } from "@pinpoint/shared";
import type { ReviewTokenResponse } from "@pinpoint/shared";
import { defaultRouteDeps, defineRoute, json } from "../http";
import type { RouteDeps, RouteHandler } from "../http";
import { issueReviewToken } from "../review-token";

export function reviewTokenRoute(deps: Partial<RouteDeps> = {}): RouteHandler {
  const secret = deps.reviewTokenSecret ?? defaultRouteDeps.reviewTokenSecret;
  return defineRoute(
    {
      op: "reviewToken.create",
      rateLimit: true,
      params: ProjectParams,
      handler: async ({ principal, params, now }) => {
        const issued = await issueReviewToken(principal.userId, params.projectId, now, {
          secret: secret(),
        });
        const body: ReviewTokenResponse = {
          reviewToken: issued.token,
          expiresAt: issued.expiresAt.toISOString(),
        };
        // The token is a credential: keep it out of every cache.
        return json(body, { headers: { "Cache-Control": "no-store" } });
      },
    },
    deps,
  );
}
