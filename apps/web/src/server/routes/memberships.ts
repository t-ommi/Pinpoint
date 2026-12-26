// Route definitions for the Membership endpoints (design "Route handlers" and "Membership
// management"; Req 23.1 to 23.8). The route files under `app/api` export these with the Prisma
// repository; tests build them with in-memory dependencies.
//
// These are not Widget routes: they accept only the Session, and only from the Pinpoint_App
// origin or without `Origin` (Req 9.8). Every one needs an Owner (`membership.list`,
// `membership.changeRole`, `membership.remove`). Change and remove name the Membership as the
// resource, so a Membership of another Project gives the Not_Found_Response before the Role
// check (Req 23.7, 23.8).
import { ChangeRoleInput, MembershipParams, ProjectParams } from "@pinpoint/shared";
import type { ListResponse } from "@pinpoint/shared";
import { defineRoute, json } from "../http";
import type { RouteDeps, RouteHandler } from "../http";
import { changeMembershipRole, listMemberships, removeMembership } from "../services/memberships";
import type { MembershipDTO, MembershipRepo } from "../services/memberships";

export function membershipRoutes(
  repo: MembershipRepo,
  deps: Partial<RouteDeps> = {},
): { list: RouteHandler; changeRole: RouteHandler; remove: RouteHandler } {
  const list = defineRoute(
    {
      op: "membership.list",
      params: ProjectParams,
      handler: async ({ params }) => {
        const items = await listMemberships(repo, params.projectId);
        return json({ items } satisfies ListResponse<MembershipDTO>);
      },
    },
    deps,
  );

  const changeRole = defineRoute(
    {
      op: "membership.changeRole",
      params: MembershipParams,
      body: ChangeRoleInput,
      resource: (params) => ({ kind: "membership", id: params.membershipId }),
      handler: async ({ params, body }) => {
        const updated = await changeMembershipRole(
          repo,
          params.projectId,
          params.membershipId,
          body.role,
        );
        return json(updated);
      },
    },
    deps,
  );

  const remove = defineRoute(
    {
      op: "membership.remove",
      params: MembershipParams,
      resource: (params) => ({ kind: "membership", id: params.membershipId }),
      handler: async ({ params }) => {
        await removeMembership(repo, params.projectId, params.membershipId);
        return new Response(null, { status: 204 });
      },
    },
    deps,
  );

  return { list, changeRole, remove };
}
