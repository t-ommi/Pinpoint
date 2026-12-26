import { inviteRoutes } from "@/server/routes/invites";
import { prismaInviteRepo } from "@/server/services/invites";
const routes = inviteRoutes(prismaInviteRepo);
export const GET = routes.list;
export const POST = routes.create;
