import { inviteRoutes } from "@/server/routes/invites";
import { prismaInviteRepo } from "@/server/services/invites";
export const POST = inviteRoutes(prismaInviteRepo).accept;
