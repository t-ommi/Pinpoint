import { inviteRoutes } from "@/server/routes/invites";
import { prismaInviteRepo } from "@/server/services/invites";
export const DELETE = inviteRoutes(prismaInviteRepo).revoke;
