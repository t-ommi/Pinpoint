// Route definitions for the Invite endpoints (design "Route handlers" and "Invite flow";
// Req 22.1, 22.3, 22.5 to 22.11). The route files under `app/api` export these with the Prisma
// repository; tests build them with in-memory dependencies.
//
// None of these are Widget routes: they accept only the Session, and only from the Pinpoint_App
// origin or without `Origin` (Req 9.8).
//
// - `GET` and `POST /projects/:projectId/invites`, `DELETE /projects/:projectId/invites/:inviteId`
//   need an Owner (`invite.list`, `invite.create`, `invite.revoke`). Revoke names the Invite as
//   the resource, so an Invite of another Project gives the Not_Found_Response.
// - `GET /invites/:token` and `POST /invites/:token/accept` need only a signed-in User. Every
//   invalid Invite gives the same 410 body (Req 22.6).
import { CreateInviteInput, InviteParams, ProjectParams } from "@pinpoint/shared";
import type { ListResponse } from "@pinpoint/shared";
import { z } from "zod";
import { defaultRouteDeps, defineRoute, json } from "../http";
import type { RouteDeps, RouteHandler } from "../http";
import {
  acceptInvite,
  createInvite,
  listPendingInvites,
  revokeInvite,
  showInvite,
} from "../services/invites";
import type { InviteDTO, InviteRepo } from "../services/invites";

/**
 * Path of `/invites/:token`. Any string is accepted here; a token of the wrong shape matches no
 * Invite and gets the generic 410, the same as an unknown one (Req 22.6).
 */
export const InviteTokenParams = z.strictObject({ token: z.string() });

/** Invite tokens and links are credentials: keep their responses out of every cache. */
const NO_STORE = { "Cache-Control": "no-store" } as const;

export type InviteRouteOptions = {
  /** Token source for tests; defaults to 32 random bytes. */
  newToken?: () => string;
};

export function inviteRoutes(
  repo: InviteRepo,
  deps: Partial<RouteDeps> = {},
  options: InviteRouteOptions = {},
): {
  list: RouteHandler;
  create: RouteHandler;
  revoke: RouteHandler;
  show: RouteHandler;
  accept: RouteHandler;
} {
  const appUrl = deps.appUrl ?? defaultRouteDeps.appUrl;

  const list = defineRoute(
    {
      op: "invite.list",
      params: ProjectParams,
      handler: async ({ params, now }) => {
        const items = await listPendingInvites(repo, params.projectId, now);
        return json({ items } satisfies ListResponse<InviteDTO>);
      },
    },
    deps,
  );

  const create = defineRoute(
    {
      op: "invite.create",
      rateLimit: true,
      params: ProjectParams,
      body: CreateInviteInput,
      handler: async ({ params, body, now }) => {
        const created = await createInvite(repo, params.projectId, body, {
          appUrl: appUrl(),
          now,
          newToken: options.newToken,
        });
        return json(created, { status: 201, headers: NO_STORE });
      },
    },
    deps,
  );

  const revoke = defineRoute(
    {
      op: "invite.revoke",
      rateLimit: true,
      params: InviteParams,
      resource: (params) => ({ kind: "invite", id: params.inviteId }),
      handler: async ({ params }) => {
        await revokeInvite(repo, params.projectId, params.inviteId);
        return new Response(null, { status: 204 });
      },
    },
    deps,
  );

  const show = defineRoute(
    {
      params: InviteTokenParams,
      handler: async ({ params, now }) => {
        const preview = await showInvite(repo, params.token, now);
        return json(preview, { headers: NO_STORE });
      },
    },
    deps,
  );

  const accept = defineRoute(
    {
      params: InviteTokenParams,
      handler: async ({ params, principal, now }) => {
        const accepted = await acceptInvite(repo, principal.userId, params.token, now);
        return json(accepted, { headers: NO_STORE });
      },
    },
    deps,
  );

  return { list, create, revoke, show, accept };
}
